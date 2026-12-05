import { randomBytes } from 'node:crypto';
import {
  asRecord,
  asString,
  HttpError,
  json,
  requireHeader,
  type MockRequest,
  type MockResponse,
} from './http.js';
import type { Faults, IdempotencyStore } from './harness.js';

type AuthorizationStatus = 'AUTHORIZED' | 'CAPTURED' | 'VOIDED' | 'REFUNDED';

interface Authorization {
  id: string;
  amountCents: number;
  currency: string;
  reference: string;
  status: AuthorizationStatus;
}

/** Test tokens that decline, mirroring how real PSP sandboxes expose failure cases. */
export const DECLINING_TOKENS: Record<string, string> = {
  tok_declined: 'insufficient_funds',
  tok_expired_card: 'expired_card',
};

/** Mock payment service provider: authorize, capture, void (refund if already captured). */
export class PaymentProvider {
  private readonly authorizations = new Map<string, Authorization>();

  constructor(
    private readonly faults: Faults,
    private readonly idempotency: IdempotencyStore,
  ) {}

  authorize(request: MockRequest): Promise<MockResponse> {
    const key = requireHeader(request, 'idempotency-key');
    return this.faults.apply('psp.authorize', () =>
      this.idempotency.run('psp.authorize', key, request.body, () => {
        const input = asRecord(request.body);
        const amountCents = input['amountCents'];
        const currency = input['currency'];
        const token = input['paymentToken'];
        if (
          typeof amountCents !== 'number' ||
          !Number.isInteger(amountCents) ||
          amountCents <= 0 ||
          typeof currency !== 'string' ||
          !/^[A-Z]{3}$/.test(currency) ||
          typeof token !== 'string' ||
          !token.startsWith('tok_')
        ) {
          throw new HttpError(
            400,
            'INVALID_AUTHORIZATION',
            'amountCents, currency and paymentToken are required',
          );
        }
        const declineCode = DECLINING_TOKENS[token];
        if (declineCode) {
          throw new HttpError(402, 'CARD_DECLINED', 'The card was declined', { declineCode });
        }
        const authorization: Authorization = {
          id: `auth_${randomBytes(10).toString('hex')}`,
          amountCents,
          currency,
          reference: asString(input['reference']),
          status: 'AUTHORIZED',
        };
        this.authorizations.set(authorization.id, authorization);
        return json(201, { authorizationId: authorization.id, status: authorization.status });
      }),
    );
  }

  capture(request: MockRequest): Promise<MockResponse> {
    const key = requireHeader(request, 'idempotency-key');
    const id = request.params['authorizationId'] ?? '';
    return this.faults.apply('psp.capture', () =>
      this.idempotency.run('psp.capture', key, { id, body: request.body }, () => {
        const authorization = this.find(id);
        const amount = asRecord(request.body)['amountCents'];
        if (typeof amount !== 'number' || amount <= 0 || amount > authorization.amountCents) {
          throw new HttpError(
            400,
            'INVALID_CAPTURE',
            'Capture amount must be positive and within the authorization',
          );
        }
        if (authorization.status !== 'AUTHORIZED' && authorization.status !== 'CAPTURED') {
          throw new HttpError(
            409,
            'NOT_CAPTURABLE',
            `Authorization is ${authorization.status.toLowerCase()}`,
          );
        }
        authorization.status = 'CAPTURED';
        return json(200, { authorizationId: id, status: authorization.status });
      }),
    );
  }

  void(request: MockRequest): Promise<MockResponse> {
    const key = requireHeader(request, 'idempotency-key');
    const id = request.params['authorizationId'] ?? '';
    return this.faults.apply('psp.void', () =>
      this.idempotency.run('psp.void', key, { id }, () => {
        const authorization = this.find(id);
        if (authorization.status === 'AUTHORIZED') {
          authorization.status = 'VOIDED';
        } else if (authorization.status === 'CAPTURED') {
          authorization.status = 'REFUNDED';
        }
        return json(200, { authorizationId: id, status: authorization.status });
      }),
    );
  }

  stats(): Record<AuthorizationStatus, number> {
    const stats: Record<AuthorizationStatus, number> = {
      AUTHORIZED: 0,
      CAPTURED: 0,
      VOIDED: 0,
      REFUNDED: 0,
    };
    for (const authorization of this.authorizations.values()) {
      stats[authorization.status] += 1;
    }
    return stats;
  }

  status(id: string): AuthorizationStatus | null {
    return this.authorizations.get(id)?.status ?? null;
  }

  reset(): void {
    this.authorizations.clear();
  }

  private find(id: string): Authorization {
    const authorization = this.authorizations.get(id);
    if (!authorization) {
      throw new HttpError(404, 'AUTHORIZATION_NOT_FOUND', 'Unknown authorization');
    }
    return authorization;
  }
}
