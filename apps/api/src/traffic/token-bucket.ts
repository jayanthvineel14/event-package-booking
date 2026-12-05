import type { RateLimitPolicy } from '../config/app-config.js';

export interface BucketState {
  tokens: number;
  refilledAt: Date;
}

export interface TakeResult {
  allowed: boolean;
  state: BucketState;
  retryAfterSeconds: number;
}

/**
 * Token bucket: `capacity` requests in a burst, refilled continuously at `refillPerMinute`.
 * Pure so the arithmetic is unit tested; the database only stores the state.
 */
export function takeToken(
  state: BucketState | null,
  policy: RateLimitPolicy,
  now: Date,
): TakeResult {
  const perMs = policy.refillPerMinute / 60_000;
  const elapsed = state ? Math.max(0, now.getTime() - state.refilledAt.getTime()) : 0;
  const tokens = state
    ? Math.min(policy.capacity, state.tokens + elapsed * perMs)
    : policy.capacity;
  const refilledAt = state && state.refilledAt > now ? state.refilledAt : now;
  if (tokens >= 1) {
    return { allowed: true, state: { tokens: tokens - 1, refilledAt }, retryAfterSeconds: 0 };
  }
  const waitMs = (1 - tokens) / perMs;
  return {
    allowed: false,
    state: { tokens, refilledAt },
    retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)),
  };
}
