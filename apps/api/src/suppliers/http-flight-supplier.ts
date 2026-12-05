import { Injectable } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import type { IsoDate } from '../common/dates.js';
import { errorOf, requestJson } from './http-json.js';
import {
  FlightSupplier,
  SupplierRejectedError,
  type Airport,
  type FlightHold,
  type FlightHoldRequest,
  type FlightOffer,
} from './supplier.types.js';

@Injectable()
export class HttpFlightSupplier extends FlightSupplier {
  constructor(private readonly config: AppConfig) {
    super();
  }

  async airports(): Promise<Airport[]> {
    return this.expect<Airport[]>(await this.call('GET', '/airports'), [200]);
  }

  async search(params: {
    origin: string;
    destination: string;
    date: IsoDate;
    passengers: number;
  }): Promise<FlightOffer[]> {
    const query = new URLSearchParams({
      origin: params.origin,
      destination: params.destination,
      date: params.date,
      passengers: String(params.passengers),
    });
    return this.expect<FlightOffer[]>(
      await this.call('GET', `/flights?${query.toString()}`),
      [200],
    );
  }

  async getFlight(flightId: string): Promise<FlightOffer | null> {
    const result = await this.call('GET', `/flights/${encodeURIComponent(flightId)}`);
    return result.status === 404 ? null : this.expect<FlightOffer>(result, [200]);
  }

  async createHold(request: FlightHoldRequest, idempotencyKey: string): Promise<FlightHold> {
    return this.expect<FlightHold>(
      await this.call('POST', '/holds', request, idempotencyKey),
      [200, 201],
    );
  }

  async confirmHold(token: string, idempotencyKey: string): Promise<{ recordLocator: string }> {
    return this.expect<{ recordLocator: string }>(
      await this.call('POST', `/holds/${encodeURIComponent(token)}/confirm`, {}, idempotencyKey),
      [200],
    );
  }

  async cancel(token: string, idempotencyKey: string): Promise<void> {
    const result = await this.call(
      'POST',
      `/holds/${encodeURIComponent(token)}/cancel`,
      {},
      idempotencyKey,
    );
    if (result.status !== 404) {
      this.expect(result, [200]);
    }
  }

  private call(method: 'GET' | 'POST', path: string, body?: unknown, idempotencyKey?: string) {
    return requestJson(`${this.config.supplierBaseUrl}${path}`, {
      method,
      body,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      timeoutMs: this.config.supplierTimeoutMs,
    });
  }

  private expect<T>(result: { status: number; body: unknown }, ok: number[]): T {
    if (!ok.includes(result.status)) {
      const error = errorOf(result.body);
      throw new SupplierRejectedError(error.code, error.message);
    }
    return result.body as T;
  }
}
