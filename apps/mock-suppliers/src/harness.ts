import { errorBody, HttpError, json, type MockResponse } from './http.js';

export const FAULT_OPERATIONS = [
  'airline.hold',
  'airline.confirm',
  'airline.cancel',
  'psp.authorize',
  'psp.capture',
  'psp.void',
  'ticketing.receive',
] as const;
export type FaultOperation = (typeof FAULT_OPERATIONS)[number];

export interface FaultSpec {
  operation: FaultOperation;
  /** How many calls the fault applies to. */
  times: number;
  /** `error` answers with `status`; `delay` waits `delayMs` and then behaves normally. */
  mode: 'error' | 'delay';
  status: number;
  /** `after` performs the operation, then reports an error: a lost response. */
  phase: 'before' | 'after';
  delayMs: number;
}

/** Programmable failures so tests and the smoke script can exercise retries and compensation. */
export class Faults {
  private readonly active = new Map<FaultOperation, FaultSpec>();

  set(spec: FaultSpec): void {
    this.active.set(spec.operation, { ...spec });
  }

  clear(): void {
    this.active.clear();
  }

  list(): FaultSpec[] {
    return [...this.active.values()];
  }

  async apply(operation: FaultOperation, work: () => Promise<MockResponse>): Promise<MockResponse> {
    const fault = this.active.get(operation);
    if (!fault || fault.times <= 0) {
      return work();
    }
    fault.times -= 1;
    if (fault.times === 0) {
      this.active.delete(operation);
    }
    if (fault.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, fault.delayMs));
    }
    if (fault.mode === 'delay') {
      return work();
    }
    if (fault.phase === 'after') {
      await work();
    }
    return json(
      fault.status,
      errorBody('INJECTED_FAULT', `Injected ${fault.status} for ${operation}`),
    );
  }
}

/**
 * Stores the first response for each idempotency key and replays it for retries with the same
 * body. Server errors are not stored, so a retry after a 5xx runs again.
 */
export class IdempotencyStore {
  private readonly entries = new Map<string, { fingerprint: string; response: MockResponse }>();

  async run(
    scope: string,
    key: string,
    body: unknown,
    work: () => MockResponse | Promise<MockResponse>,
  ) {
    const id = `${scope}:${key}`;
    const fingerprint = JSON.stringify(body ?? null);
    const existing = this.entries.get(id);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new HttpError(
          422,
          'IDEMPOTENCY_KEY_REUSED',
          'Idempotency key reused with a different body',
        );
      }
      return existing.response;
    }
    let response: MockResponse;
    try {
      response = await work();
    } catch (error) {
      if (!(error instanceof HttpError) || error.status >= 500) {
        throw error;
      }
      response = json(error.status, errorBody(error.code, error.message, error.extra));
    }
    if (response.status < 500) {
      this.entries.set(id, { fingerprint, response });
    }
    return response;
  }

  clear(): void {
    this.entries.clear();
  }
}
