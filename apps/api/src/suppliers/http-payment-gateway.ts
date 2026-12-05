import { Injectable } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import { errorOf, requestJson } from './http-json.js';
import { PaymentDeclinedError, PaymentGateway, SupplierRejectedError } from './supplier.types.js';

@Injectable()
export class HttpPaymentGateway extends PaymentGateway {
  constructor(private readonly config: AppConfig) {
    super();
  }

  async authorize(
    request: { amountCents: number; currency: string; paymentToken: string; reference: string },
    idempotencyKey: string,
  ): Promise<{ authorizationId: string }> {
    const result = await this.post('/authorizations', request, idempotencyKey);
    if (result.status === 402) {
      const error = errorOf(result.body);
      throw new PaymentDeclinedError(error.declineCode ?? error.code, error.message);
    }
    this.assertOk(result, [200, 201]);
    return result.body as { authorizationId: string };
  }

  async capture(
    authorizationId: string,
    amountCents: number,
    idempotencyKey: string,
  ): Promise<void> {
    const result = await this.post(
      `/authorizations/${encodeURIComponent(authorizationId)}/capture`,
      { amountCents },
      idempotencyKey,
    );
    this.assertOk(result, [200]);
  }

  async void(authorizationId: string, idempotencyKey: string): Promise<void> {
    const result = await this.post(
      `/authorizations/${encodeURIComponent(authorizationId)}/void`,
      {},
      idempotencyKey,
    );
    this.assertOk(result, [200]);
  }

  private post(path: string, body: unknown, idempotencyKey: string) {
    return requestJson(`${this.config.pspBaseUrl}${path}`, {
      method: 'POST',
      body,
      idempotencyKey,
      timeoutMs: this.config.supplierTimeoutMs,
    });
  }

  private assertOk(result: { status: number; body: unknown }, ok: number[]): void {
    if (!ok.includes(result.status)) {
      const error = errorOf(result.body);
      throw new SupplierRejectedError(error.code, error.message);
    }
  }
}
