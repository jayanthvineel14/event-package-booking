/** A fresh Idempotency-Key. Reuse the same key when retrying the same request. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
