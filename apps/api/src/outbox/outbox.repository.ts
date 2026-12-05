import { Injectable } from '@nestjs/common';
import type { Queryable } from '../database/database.js';

export type OutboxTopic =
  | 'booking.confirmed'
  | 'booking.failed'
  | 'tickets.issue_requested'
  | 'hold.expired'
  | 'hold.released'
  | 'marketing.export_created';

export interface OutboxMessage {
  topic: OutboxTopic;
  aggregateId: string;
  payload: Record<string, unknown>;
}

export interface OutboxRecord extends OutboxMessage {
  id: number;
  eventId: string;
  occurredAt: Date;
  attempts: number;
}

/**
 * Events are written in the same transaction as the state change they describe, then delivered
 * by the publisher. Delivery is at-least-once; consumers de-duplicate on `eventId`.
 */
@Injectable()
export class OutboxRepository {
  async enqueue(client: Queryable, messages: readonly OutboxMessage[], now: Date): Promise<void> {
    for (const message of messages) {
      await client.query(
        `INSERT INTO outbox (topic, aggregate_id, payload, occurred_at, available_at)
         VALUES ($1, $2, $3, $4, $4)`,
        [message.topic, message.aggregateId, JSON.stringify(message.payload), now],
      );
    }
  }

  /** Locks a batch of due messages; other publishers skip them instead of waiting. */
  async claimDue(client: Queryable, now: Date, limit: number): Promise<OutboxRecord[]> {
    const { rows } = await client.query<OutboxRecord>(
      `SELECT id, event_id AS "eventId", topic, aggregate_id AS "aggregateId", payload,
              occurred_at AS "occurredAt", attempts
         FROM outbox
        WHERE published_at IS NULL AND available_at <= $1
        ORDER BY id
        LIMIT $2
        FOR UPDATE SKIP LOCKED`,
      [now, limit],
    );
    return rows;
  }

  async markPublished(client: Queryable, id: number, now: Date): Promise<void> {
    await client.query(
      `UPDATE outbox SET published_at = $2, attempts = attempts + 1, last_error = NULL WHERE id = $1`,
      [id, now],
    );
  }

  async markFailed(client: Queryable, id: number, retryAt: Date, error: string): Promise<void> {
    await client.query(
      `UPDATE outbox SET attempts = attempts + 1, available_at = $2, last_error = $3 WHERE id = $1`,
      [id, retryAt, error.slice(0, 500)],
    );
  }
}
