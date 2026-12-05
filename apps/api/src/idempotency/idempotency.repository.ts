import { Injectable } from '@nestjs/common';
import { addSeconds } from '../common/dates.js';
import { Database } from '../database/database.js';

export type BeginOutcome =
  | { kind: 'proceed' }
  | { kind: 'replay'; status: number; body: unknown }
  | { kind: 'mismatch' }
  | { kind: 'in-progress' };

interface KeyRow {
  requestHash: string;
  status: 'IN_PROGRESS' | 'COMPLETED';
  responseStatus: number | null;
  responseBody: unknown;
  lockedUntil: Date;
}

@Injectable()
export class IdempotencyRepository {
  constructor(private readonly db: Database) {}

  /**
   * Claims a key for this request. The primary key makes the claim atomic: of two concurrent
   * requests with one key, exactly one proceeds. A claim whose lock lapsed (the worker crashed)
   * can be taken over.
   */
  async begin(
    customerId: string,
    scope: string,
    key: string,
    requestHash: string,
    now: Date,
    lockSeconds: number,
  ): Promise<BeginOutcome> {
    const lockedUntil = addSeconds(now, lockSeconds);
    const inserted = await this.db.query(
      `INSERT INTO idempotency_keys (customer_id, scope, key, request_hash, status, locked_until, created_at)
       VALUES ($1, $2, $3, $4, 'IN_PROGRESS', $5, $6)
       ON CONFLICT (customer_id, scope, key) DO NOTHING`,
      [customerId, scope, key, requestHash, lockedUntil, now],
    );
    if (inserted.rowCount === 1) {
      return { kind: 'proceed' };
    }

    const { rows } = await this.db.query<KeyRow>(
      `SELECT request_hash AS "requestHash", status, response_status AS "responseStatus",
              response_body AS "responseBody", locked_until AS "lockedUntil"
         FROM idempotency_keys WHERE customer_id = $1 AND scope = $2 AND key = $3`,
      [customerId, scope, key],
    );
    const existing = rows[0];
    if (!existing) {
      // Abandoned between our insert and select; let the client retry.
      return { kind: 'in-progress' };
    }
    if (existing.requestHash !== requestHash) {
      return { kind: 'mismatch' };
    }
    if (existing.status === 'COMPLETED') {
      return {
        kind: 'replay',
        status: existing.responseStatus ?? 200,
        body: existing.responseBody,
      };
    }
    const takeover = await this.db.query(
      `UPDATE idempotency_keys SET locked_until = $4
        WHERE customer_id = $1 AND scope = $2 AND key = $3
          AND status = 'IN_PROGRESS' AND locked_until <= $5`,
      [customerId, scope, key, lockedUntil, now],
    );
    return takeover.rowCount === 1 ? { kind: 'proceed' } : { kind: 'in-progress' };
  }

  async complete(
    customerId: string,
    scope: string,
    key: string,
    status: number,
    body: unknown,
    now: Date,
  ): Promise<void> {
    await this.db.query(
      `UPDATE idempotency_keys
          SET status = 'COMPLETED', response_status = $4, response_body = $5, completed_at = $6
        WHERE customer_id = $1 AND scope = $2 AND key = $3`,
      [customerId, scope, key, status, JSON.stringify(body ?? null), now],
    );
  }

  /** Forgets an in-progress claim so the client can retry after a transient failure. */
  async abandon(customerId: string, scope: string, key: string): Promise<void> {
    await this.db.query(
      `DELETE FROM idempotency_keys
        WHERE customer_id = $1 AND scope = $2 AND key = $3 AND status = 'IN_PROGRESS'`,
      [customerId, scope, key],
    );
  }

  async prune(olderThan: Date): Promise<number> {
    const { rowCount } = await this.db.query('DELETE FROM idempotency_keys WHERE created_at < $1', [
      olderThan,
    ]);
    return rowCount ?? 0;
  }
}
