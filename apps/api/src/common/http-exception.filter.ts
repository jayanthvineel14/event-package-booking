import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { DomainError, ReplayedErrorResponse, type ErrorBody, type ErrorCode } from './errors.js';

const STATUS_CODES: Partial<Record<number, ErrorCode>> = {
  [HttpStatus.BAD_REQUEST]: 'VALIDATION_FAILED',
  [HttpStatus.UNAUTHORIZED]: 'UNAUTHENTICATED',
  [HttpStatus.FORBIDDEN]: 'FORBIDDEN',
  [HttpStatus.NOT_FOUND]: 'NOT_FOUND',
};

/** Renders every error in the same `{ error: { code, message, violations?, details? } }` shape. */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();

    if (exception instanceof ReplayedErrorResponse) {
      response.setHeader('Idempotent-Replayed', 'true');
      response.status(exception.status).json(exception.body);
      return;
    }

    if (exception instanceof DomainError) {
      const retryAfter = exception.details['retryAfterSeconds'];
      if (typeof retryAfter === 'number') {
        response.setHeader('Retry-After', String(retryAfter));
      }
      response.status(exception.status).json(exception.toBody());
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body: ErrorBody = {
        error: {
          code: STATUS_CODES[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'VALIDATION_FAILED'),
          message: exception.message,
        },
      };
      response.status(status).json(body);
      return;
    }

    this.logger.error(
      'Unhandled error',
      exception instanceof Error ? exception.stack : String(exception),
    );
    const body: ErrorBody = {
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
    };
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json(body);
  }
}
