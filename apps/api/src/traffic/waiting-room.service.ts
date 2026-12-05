import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { signToken, verifyToken } from '../auth/signed-token.js';
import { AppConfig } from '../config/app-config.js';
import type { RaceEvent } from '../catalog/catalog.types.js';
import { Clock } from '../common/clock.js';
import { addSeconds } from '../common/dates.js';
import { DomainError } from '../common/errors.js';
import { Database, type Queryable } from '../database/database.js';

export const QUEUE_TOKEN_TYPE = 'queue';
const QUEUE_TOKEN_TTL_SECONDS = 6 * 60 * 60;
const ADVANCE_LOCK_NAMESPACE = 74_210_002;

export type QueueEntryStatus = 'WAITING' | 'ADMITTED' | 'EXPIRED' | 'COMPLETED';

interface QueueEntry {
  id: string;
  eventId: string;
  customerId: string;
  seq: number;
  status: QueueEntryStatus;
  admittedUntil: Date | null;
}

export interface QueueStatus {
  eventId: string;
  waitingRoomEnabled: boolean;
  status: QueueEntryStatus | 'NOT_REQUIRED' | 'NOT_JOINED';
  /** 1-based place in line while waiting. */
  position: number | null;
  admittedUntil: string | null;
  queueToken: string | null;
}

const ENTRY_COLUMNS = `id, event_id AS "eventId", customer_id AS "customerId", seq, status,
  admitted_until AS "admittedUntil"`;

/**
 * Virtual waiting room for on-sale spikes. Shoppers join a FIFO line; a bounded number are
 * admitted at a time, each for a limited window. Only admitted shoppers may create holds while
 * the room is enabled. Admission is computed in PostgreSQL so all replicas agree.
 */
@Injectable()
export class WaitingRoomService {
  constructor(
    private readonly db: Database,
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  async join(event: RaceEvent, customerId: string): Promise<QueueStatus> {
    if (!event.waitingRoomEnabled) {
      return this.notRequired(event);
    }
    const now = this.clock.now();
    const { rows } = await this.db.query<QueueEntry>(
      `INSERT INTO waiting_room_entries (id, event_id, customer_id, seq, status, joined_at)
       VALUES ($1, $2, $3, nextval('waiting_room_seq'), 'WAITING', $4)
       ON CONFLICT (event_id, customer_id) DO UPDATE SET
         seq = CASE WHEN ${REJOIN_CONDITION} THEN EXCLUDED.seq ELSE waiting_room_entries.seq END,
         joined_at = CASE WHEN ${REJOIN_CONDITION} THEN EXCLUDED.joined_at ELSE waiting_room_entries.joined_at END,
         admitted_at = CASE WHEN ${REJOIN_CONDITION} THEN NULL ELSE waiting_room_entries.admitted_at END,
         admitted_until = CASE WHEN ${REJOIN_CONDITION} THEN NULL ELSE waiting_room_entries.admitted_until END,
         status = CASE WHEN ${REJOIN_CONDITION} THEN 'WAITING' ELSE waiting_room_entries.status END
       RETURNING ${ENTRY_COLUMNS}`,
      [randomUUID(), event.id, customerId, now],
    );
    await this.advance(event);
    return this.describe(event, rows[0]?.id ?? null);
  }

  async status(event: RaceEvent, customerId: string): Promise<QueueStatus> {
    if (!event.waitingRoomEnabled) {
      return this.notRequired(event);
    }
    await this.advance(event);
    const { rows } = await this.db.query<{ id: string }>(
      'SELECT id FROM waiting_room_entries WHERE event_id = $1 AND customer_id = $2',
      [event.id, customerId],
    );
    return this.describe(event, rows[0]?.id ?? null);
  }

  /**
   * Expires lapsed admissions and admits the next shoppers in line up to capacity. Concurrent
   * callers skip instead of queueing behind the advisory lock.
   */
  async advance(event: RaceEvent): Promise<number> {
    const now = this.clock.now();
    return this.db.transaction(async (client) => {
      const { rows: lock } = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_xact_lock($1, hashtext($2)) AS locked',
        [ADVANCE_LOCK_NAMESPACE, event.id],
      );
      if (!lock[0]?.locked) {
        return 0;
      }
      await client.query(
        `UPDATE waiting_room_entries SET status = 'EXPIRED'
          WHERE event_id = $1 AND status = 'ADMITTED' AND admitted_until <= $2`,
        [event.id, now],
      );
      const { rows } = await client.query<{ active: number }>(
        `SELECT count(*)::int AS active FROM waiting_room_entries WHERE event_id = $1 AND status = 'ADMITTED'`,
        [event.id],
      );
      const slots = event.waitingRoomCapacity - (rows[0]?.active ?? 0);
      if (slots <= 0) {
        return 0;
      }
      const { rowCount } = await client.query(
        `UPDATE waiting_room_entries
            SET status = 'ADMITTED', admitted_at = $2, admitted_until = $3
          WHERE id IN (
            SELECT id FROM waiting_room_entries
             WHERE event_id = $1 AND status = 'WAITING'
             ORDER BY seq
             LIMIT $4)`,
        [event.id, now, addSeconds(now, event.admissionTtlSeconds), slots],
      );
      return rowCount ?? 0;
    });
  }

  /** Frees the shopper's slot once they have booked. */
  async complete(eventId: string, customerId: string, q: Queryable = this.db): Promise<void> {
    await q.query(
      `UPDATE waiting_room_entries SET status = 'COMPLETED'
        WHERE event_id = $1 AND customer_id = $2 AND status = 'ADMITTED'`,
      [eventId, customerId],
    );
  }

  /** Throws unless the waiting room is off or the token belongs to a currently admitted shopper. */
  async assertAdmitted(
    event: RaceEvent,
    customerId: string,
    token: string | undefined,
  ): Promise<void> {
    if (!event.waitingRoomEnabled) {
      return;
    }
    const now = this.clock.now();
    const claims = token
      ? verifyToken(token, this.config.tokenSecret, QUEUE_TOKEN_TYPE, now)
      : null;
    if (!claims || claims.sub !== customerId || claims['evt'] !== event.id) {
      throw new DomainError(
        403,
        'QUEUE_TOKEN_REQUIRED',
        'Demand is high right now. Join the waiting room to continue.',
      );
    }
    const status = await this.describe(event, String(claims['eid']));
    if (status.status === 'ADMITTED') {
      return;
    }
    if (status.status === 'WAITING') {
      throw new DomainError(
        403,
        'QUEUE_NOT_ADMITTED',
        `You are number ${status.position ?? '?'} in line. We will let you in shortly.`,
        [],
        { position: status.position },
      );
    }
    throw new DomainError(
      403,
      'QUEUE_ADMISSION_EXPIRED',
      'Your shopping window has ended. Rejoin the waiting room to continue.',
    );
  }

  async stats(eventId: string): Promise<Record<QueueEntryStatus, number>> {
    const { rows } = await this.db.query<{ status: QueueEntryStatus; count: number }>(
      `SELECT status, count(*)::int AS count FROM waiting_room_entries WHERE event_id = $1 GROUP BY status`,
      [eventId],
    );
    const stats: Record<QueueEntryStatus, number> = {
      WAITING: 0,
      ADMITTED: 0,
      EXPIRED: 0,
      COMPLETED: 0,
    };
    for (const row of rows) {
      stats[row.status] = row.count;
    }
    return stats;
  }

  private async describe(event: RaceEvent, entryId: string | null): Promise<QueueStatus> {
    const now = this.clock.now();
    const { rows } = entryId
      ? await this.db.query<QueueEntry & { position: number }>(
          `SELECT ${ENTRY_COLUMNS},
                  (SELECT count(*)::int + 1 FROM waiting_room_entries ahead
                    WHERE ahead.event_id = e.event_id AND ahead.status = 'WAITING' AND ahead.seq < e.seq) AS position
             FROM waiting_room_entries e WHERE id = $1`,
          [entryId],
        )
      : { rows: [] };
    const entry = rows[0];
    if (!entry) {
      return { ...this.notRequired(event), waitingRoomEnabled: true, status: 'NOT_JOINED' };
    }
    const lapsed =
      entry.status === 'ADMITTED' && entry.admittedUntil !== null && entry.admittedUntil <= now;
    const status: QueueEntryStatus = lapsed ? 'EXPIRED' : entry.status;
    return {
      eventId: event.id,
      waitingRoomEnabled: true,
      status,
      position: status === 'WAITING' ? entry.position : null,
      admittedUntil:
        status === 'ADMITTED' && entry.admittedUntil ? entry.admittedUntil.toISOString() : null,
      queueToken: signToken(
        {
          typ: QUEUE_TOKEN_TYPE,
          sub: entry.customerId,
          eid: entry.id,
          evt: event.id,
          exp: Math.floor(now.getTime() / 1000) + QUEUE_TOKEN_TTL_SECONDS,
        },
        this.config.tokenSecret,
      ),
    };
  }

  private notRequired(event: RaceEvent): QueueStatus {
    return {
      eventId: event.id,
      waitingRoomEnabled: false,
      status: 'NOT_REQUIRED',
      position: null,
      admittedUntil: null,
      queueToken: null,
    };
  }
}

/** An entry re-joins at the back of the line once its admission has lapsed or been used. */
const REJOIN_CONDITION = `(waiting_room_entries.status IN ('EXPIRED', 'COMPLETED')
  OR (waiting_room_entries.status = 'ADMITTED' AND waiting_room_entries.admitted_until <= EXCLUDED.joined_at))`;
