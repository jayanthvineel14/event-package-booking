import { SupplierUnavailableError } from './supplier.types.js';

export interface HttpResult {
  status: number;
  body: unknown;
}

/**
 * Minimal JSON-over-HTTP call with a hard timeout. Network failures, timeouts and 5xx responses
 * become SupplierUnavailableError; any other status is returned for the caller to interpret.
 */
export async function requestJson(
  url: string,
  init: { method: 'GET' | 'POST'; body?: unknown; idempotencyKey?: string; timeoutMs: number },
): Promise<HttpResult> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: init.method,
      headers: {
        accept: 'application/json',
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(init.idempotencyKey ? { 'idempotency-key': init.idempotencyKey } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(init.timeoutMs),
    });
  } catch (error) {
    throw new SupplierUnavailableError(
      `${init.method} ${url} failed: ${(error as Error).message}`,
      {
        cause: error,
      },
    );
  }
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (response.status >= 500) {
    throw new SupplierUnavailableError(`${init.method} ${url} returned ${response.status}`);
  }
  return { status: response.status, body };
}

export function errorOf(body: unknown): { code: string; message: string; declineCode?: string } {
  if (typeof body === 'object' && body !== null && 'error' in body) {
    const error = (body as { error: Record<string, unknown> }).error;
    return {
      code: typeof error['code'] === 'string' ? error['code'] : 'UNKNOWN',
      message:
        typeof error['message'] === 'string' ? error['message'] : 'Supplier rejected the request',
      ...(typeof error['declineCode'] === 'string' ? { declineCode: error['declineCode'] } : {}),
    };
  }
  return { code: 'UNKNOWN', message: 'Supplier rejected the request' };
}
