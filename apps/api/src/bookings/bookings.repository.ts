import { Injectable } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import { Clock } from '../common/clock.js';
import { addSeconds } from '../common/dates.js';
import { Database, type Queryable } from '../database/database.js';
import { HoldsRepository } from '../holds/holds.repository.js';
import { OutboxRepository, type OutboxMessage } from '../outbox/outbox.repository.js';
import { ConcurrentTransitionError, type BookingSagaStore } from './saga/booking-saga.js';
import {
  assertTransition,
  type BookingPatch,
  type BookingRecord,
  type BookingStatus,
} from './saga/booking-state.js';

const COLUMNS = `id, reference, hold_id AS "holdId", customer_id AS "customerId", event_id AS "eventId",
  status, has_flight AS "hasFlight", amount_cents AS "amountCents", currency,
  payment_token AS "paymentToken", payment_authorization_id AS "paymentAuthorizationId",
  payment_captured_at AS "paymentCapturedAt", inventory_confirmed_at AS "inventoryConfirmedAt",
  flight_record_locator AS "flightRecordLocator", failure_code AS "failureCode",
  failure_message AS "failureMessage", attempts, last_error AS "lastError",
  lease_until AS "leaseUntil", created_at AS "createdAt", updated_at AS "updatedAt",
  completed_at AS "completedAt"`;

export type NewBooking = Pick<
  BookingRecord,
  | 'id'
  | 'reference'
  | 'holdId'
  | 'customerId'
  | 'eventId'
  | 'hasFlight'
  | 'amountCents'
  | 'currency'
  | 'paymentToken'
>;

/** Persistence for the booking saga: every transition is one conditional UPDATE plus its log row. */
@Injectable()
export class BookingsRepository implements BookingSagaStore {
  constructor(
    private readonly db: Database,
    private readonly holds: HoldsRepository,
    private readonly outbox: OutboxRepository,
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  async insert(client: Queryable, booking: NewBooking): Promise<void> {
    const now = this.clock.now();
    await client.query(
      `INSERT INTO bookings (id, reference, hold_id, customer_id, event_id, status, has_flight,
                             amount_cents, currency, payment_token, lease_until, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'STARTED', $6, $7, $8, $9, $10, $11, $11)`,
      [
        booking.id,
        booking.reference,
        booking.holdId,
        booking.customerId,
        booking.eventId,
        booking.hasFlight,
        booking.amountCents,
        booking.currency,
        booking.paymentToken,
        addSeconds(now, this.config.bookingLeaseSeconds),
        now,
      ],
    );
    await client.query(
      `INSERT INTO booking_transitions (booking_id, from_status, to_status, detail, occurred_at)
       VALUES ($1, NULL, 'STARTED', NULL, $2)`,
      [booking.id, now],
    );
  }

  async load(bookingId: string): Promise<BookingRecord> {
    const booking = await this.find(bookingId);
    if (!booking) {
      throw new Error(`Booking ${bookingId} not found`);
    }
    return booking;
  }

  async find(bookingId: string, q: Queryable = this.db): Promise<BookingRecord | null> {
    const { rows } = await q.query<BookingRecord>(`SELECT ${COLUMNS} FROM bookings WHERE id = $1`, [
      bookingId,
    ]);
    return rows[0] ?? null;
  }

  async findLiveForHold(holdId: string): Promise<BookingRecord | null> {
    const { rows } = await this.db.query<BookingRecord>(
      `SELECT ${COLUMNS} FROM bookings WHERE hold_id = $1 AND status <> 'FAILED'`,
      [holdId],
    );
    return rows[0] ?? null;
  }

  async transitions(
    bookingId: string,
  ): Promise<{ from: BookingStatus | null; to: BookingStatus; detail: string | null }[]> {
    const { rows } = await this.db.query<{
      from: BookingStatus | null;
      to: BookingStatus;
      detail: string | null;
    }>(
      `SELECT from_status AS "from", to_status AS "to", detail
         FROM booking_transitions WHERE booking_id = $1 ORDER BY id`,
      [bookingId],
    );
    return rows;
  }

  async transition(
    booking: BookingRecord,
    to: BookingStatus,
    patch: BookingPatch,
    detail?: string,
  ): Promise<BookingRecord> {
    assertTransition(booking.status, to);
    const now = this.clock.now();
    return this.db.transaction(async (client) => {
      const { rows } = await client.query<BookingRecord>(
        `UPDATE bookings SET
            status = $3,
            payment_authorization_id = COALESCE($4, payment_authorization_id),
            payment_captured_at = COALESCE($5, payment_captured_at),
            inventory_confirmed_at = COALESCE($6, inventory_confirmed_at),
            flight_record_locator = COALESCE($7, flight_record_locator),
            failure_code = COALESCE($8, failure_code),
            failure_message = COALESCE($9, failure_message),
            completed_at = COALESCE($10, completed_at),
            last_error = NULL,
            updated_at = $11,
            lease_until = $12
          WHERE id = $1 AND status = $2
        RETURNING ${COLUMNS}`,
        [
          booking.id,
          booking.status,
          to,
          patch.paymentAuthorizationId ?? null,
          patch.paymentCapturedAt ?? null,
          patch.inventoryConfirmedAt ?? null,
          patch.flightRecordLocator ?? null,
          patch.failureCode ?? null,
          patch.failureMessage ?? null,
          patch.completedAt ?? null,
          now,
          addSeconds(now, this.config.bookingLeaseSeconds),
        ],
      );
      const updated = rows[0];
      if (!updated) {
        throw new ConcurrentTransitionError(booking.id);
      }
      await client.query(
        `INSERT INTO booking_transitions (booking_id, from_status, to_status, detail, occurred_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [booking.id, booking.status, to, detail ?? null, now],
      );
      const events = await this.eventsFor(client, updated);
      await this.outbox.enqueue(client, events, now);
      return updated;
    });
  }

  async recordError(bookingId: string, message: string): Promise<void> {
    await this.db.query(`UPDATE bookings SET last_error = $2, updated_at = $3 WHERE id = $1`, [
      bookingId,
      message.slice(0, 500),
      this.clock.now(),
    ]);
  }

  /** Non-terminal bookings whose executor has gone quiet (crash, timeout, failed compensation). */
  async staleIds(now: Date, limit: number): Promise<string[]> {
    const { rows } = await this.db.query<{ id: string }>(
      `SELECT id FROM bookings
        WHERE status NOT IN ('CONFIRMED', 'FAILED') AND lease_until <= $1
        ORDER BY lease_until LIMIT $2`,
      [now, limit],
    );
    return rows.map((row) => row.id);
  }

  /** Takes over a stale booking; only one replica wins the conditional update. */
  async claimLease(bookingId: string, now: Date): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `UPDATE bookings SET lease_until = $3, attempts = attempts + 1
        WHERE id = $1 AND status NOT IN ('CONFIRMED', 'FAILED') AND lease_until <= $2`,
      [bookingId, now, addSeconds(now, this.config.bookingLeaseSeconds)],
    );
    return rowCount === 1;
  }

  private async eventsFor(client: Queryable, booking: BookingRecord): Promise<OutboxMessage[]> {
    const base = {
      bookingId: booking.id,
      reference: booking.reference,
      customerId: booking.customerId,
      eventId: booking.eventId,
    };
    if (booking.status === 'FAILED') {
      return [
        {
          topic: 'booking.failed',
          aggregateId: booking.id,
          payload: { ...base, failureCode: booking.failureCode },
        },
      ];
    }
    if (booking.status !== 'CONFIRMED') {
      return [];
    }
    const [items, travellers] = await Promise.all([
      this.holds.items(client, booking.holdId),
      this.holds.travellers(client, booking.holdId),
    ]);
    return [
      {
        topic: 'booking.confirmed',
        aggregateId: booking.id,
        payload: {
          ...base,
          amountCents: booking.amountCents,
          currency: booking.currency,
          flightRecordLocator: booking.flightRecordLocator,
        },
      },
      {
        topic: 'tickets.issue_requested',
        aggregateId: booking.id,
        payload: {
          ...base,
          passes: items
            .filter((item) => item.kind === 'PASS')
            .map((item) => ({ productId: item.refId, quantity: item.quantity })),
          holders: travellers.map(({ firstName, lastName }) => ({ firstName, lastName })),
        },
      },
    ];
  }
}
