import {
  applyDecorators,
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  SetMetadata,
  UseInterceptors,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { catchError, defer, from, mergeMap, Observable, of } from 'rxjs';
import type { AuthenticatedRequest } from '../auth/auth.decorators.js';
import { AppConfig } from '../config/app-config.js';
import { Clock } from '../common/clock.js';
import { DomainError, ReplayedErrorResponse } from '../common/errors.js';
import { sha256Hex, stableStringify } from '../common/stable-json.js';
import { IdempotencyRepository } from './idempotency.repository.js';

export const IDEMPOTENCY_HEADER = 'idempotency-key';
const IDEMPOTENT_SCOPE = 'idempotency:scope';
const KEY_FORMAT = /^[A-Za-z0-9._:-]{8,128}$/;
// Nest stores @HttpCode() under this metadata key.
const HTTP_CODE_METADATA = '__httpCode__';
/** Business outcomes worth replaying. Validation, auth and server errors are not stored. */
const REPLAYABLE_ERROR_STATUSES = new Set([402, 409, 422]);

/**
 * Makes a POST endpoint safe to retry: requires an Idempotency-Key header, stores the first
 * response per (customer, endpoint, key) and replays it for retries with the same body.
 */
export const Idempotent = (scope: string) =>
  applyDecorators(SetMetadata(IDEMPOTENT_SCOPE, scope), UseInterceptors(IdempotencyInterceptor));

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly keys: IdempotencyRepository,
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const handler = context.getHandler();
    const scope = this.reflector.get<string>(IDEMPOTENT_SCOPE, handler);
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const response = context.switchToHttp().getResponse<Response>();
    const key = request.header(IDEMPOTENCY_HEADER);
    if (!key || !KEY_FORMAT.test(key)) {
      throw new DomainError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Send an Idempotency-Key header of 8 to 128 letters, digits or . _ : - characters.',
      );
    }
    const customerId = request.customer?.id;
    if (!customerId) {
      throw new Error('Idempotent routes require an authenticated customer');
    }
    const requestHash = sha256Hex(
      stableStringify({ params: request.params, body: request.body as unknown }),
    );
    const successStatus =
      this.reflector.get<number | undefined>(HTTP_CODE_METADATA, handler) ??
      (request.method === 'POST' ? 201 : 200);
    const lockSeconds = Math.max(30, this.config.bookingLeaseSeconds);

    return defer(() =>
      this.keys.begin(customerId, scope, key, requestHash, this.clock.now(), lockSeconds),
    ).pipe(
      mergeMap((outcome) => {
        switch (outcome.kind) {
          case 'replay':
            if (outcome.status >= 400) {
              throw new ReplayedErrorResponse(outcome.status, outcome.body);
            }
            response.setHeader('Idempotent-Replayed', 'true');
            return of(outcome.body);
          case 'mismatch':
            throw new DomainError(
              422,
              'IDEMPOTENCY_KEY_REUSED',
              'This Idempotency-Key was already used for a different request.',
            );
          case 'in-progress':
            throw new DomainError(
              409,
              'REQUEST_IN_PROGRESS',
              'A request with this Idempotency-Key is still being processed. Retry shortly.',
            );
          case 'proceed':
            return next.handle().pipe(
              mergeMap((body: unknown) =>
                from(
                  this.keys
                    .complete(customerId, scope, key, successStatus, body, this.clock.now())
                    .then(() => body),
                ),
              ),
              catchError((error: unknown) =>
                from(this.settleError(customerId, scope, key, error)).pipe(
                  mergeMap(() => {
                    throw error;
                  }),
                ),
              ),
            );
        }
      }),
    );
  }

  private async settleError(
    customerId: string,
    scope: string,
    key: string,
    error: unknown,
  ): Promise<void> {
    if (error instanceof DomainError && REPLAYABLE_ERROR_STATUSES.has(error.status)) {
      await this.keys.complete(
        customerId,
        scope,
        key,
        error.status,
        error.toBody(),
        this.clock.now(),
      );
    } else {
      await this.keys.abandon(customerId, scope, key);
    }
  }
}
