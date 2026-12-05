import { Injectable } from '@nestjs/common';
import type { RateLimitPolicy } from '../config/app-config.js';
import { Database } from '../database/database.js';
import { takeToken, type BucketState } from './token-bucket.js';

/**
 * Rate limiter backed by PostgreSQL so every API replica shares the same buckets. The bucket row
 * is locked for the read-modify-write, so concurrent requests for one key are serialised.
 */
@Injectable()
export class RateLimiter {
  constructor(private readonly db: Database) {}

  async consume(
    key: string,
    policy: RateLimitPolicy,
    now: Date,
  ): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    return this.db.transaction(async (client) => {
      await client.query(
        `INSERT INTO rate_limit_buckets (key, tokens, refilled_at) VALUES ($1, $2, $3)
         ON CONFLICT (key) DO NOTHING`,
        [key, policy.capacity, now],
      );
      const { rows } = await client.query<BucketState>(
        `SELECT tokens, refilled_at AS "refilledAt" FROM rate_limit_buckets WHERE key = $1 FOR UPDATE`,
        [key],
      );
      const result = takeToken(rows[0] ?? null, policy, now);
      await client.query(
        `UPDATE rate_limit_buckets SET tokens = $2, refilled_at = $3 WHERE key = $1`,
        [key, result.state.tokens, result.state.refilledAt],
      );
      return { allowed: result.allowed, retryAfterSeconds: result.retryAfterSeconds };
    });
  }

  /** Drops buckets idle long enough to be full again. */
  async prune(olderThan: Date): Promise<number> {
    const { rowCount } = await this.db.query(
      'DELETE FROM rate_limit_buckets WHERE refilled_at < $1',
      [olderThan],
    );
    return rowCount ?? 0;
  }
}
