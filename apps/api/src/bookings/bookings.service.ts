import { Injectable, Logger } from '@nestjs/common';
import { randomInt, randomUUID } from 'node:crypto';
import { Clock } from '../common/clock.js';
import { DomainError } from '../common/errors.js';
import type { Customer } from '../customers/customers.repository.js';
import { Database } from '../database/database.js';
import { HoldsRepository, type HoldRecord } from '../holds/holds.repository.js';
import { WaitingRoomService } from '../traffic/waiting-room.service.js';
import { BookingsRepository } from './bookings.repository.js';
import { BookingSaga } from './saga/booking-saga.js';
import type { BookingRecord, BookingStatus } from './saga/booking-state.js';

export interface BookingView {
  id: string;
  reference: string;
  status: BookingStatus;
  holdId: string;
  eventId: string;
  amountCents: number;
  currency: string;
  flightRecordLocator: string | null;
  failure: { code: string; message: string | null } | null;
  createdAt: string;
  completedAt: string | null;
}

const REFERENCE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

function newReference(): string {
  let value = '';
  for (let i = 0; i < 8; i += 1) {
    value += REFERENCE_ALPHABET[randomInt(REFERENCE_ALPHABET.length)];
  }
  return `BK-${value.slice(0, 4)}-${value.slice(4)}`;
}

export function toBookingView(booking: BookingRecord): BookingView {
  return {
    id: booking.id,
    reference: booking.reference,
    status: booking.status,
    holdId: booking.holdId,
    eventId: booking.eventId,
    amountCents: booking.amountCents,
    currency: booking.currency,
    flightRecordLocator: booking.flightRecordLocator,
    failure: booking.failureCode
      ? { code: booking.failureCode, message: booking.failureMessage }
      : null,
    createdAt: booking.createdAt.toISOString(),
    completedAt: booking.completedAt ? booking.completedAt.toISOString() : null,
  };
}

@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    private readonly db: Database,
    private readonly holds: HoldsRepository,
    private readonly bookings: BookingsRepository,
    private readonly saga: BookingSaga,
    private readonly waitingRoom: WaitingRoomService,
    private readonly clock: Clock,
  ) {}

  /**
   * Claims the hold for checkout (ACTIVE -> CHECKOUT, only if unexpired) and records the booking
   * in one transaction, then runs the saga. The price charged is the hold's locked total.
   */
  async checkout(customer: Customer, holdId: string, paymentToken: string): Promise<BookingView> {
    const bookingId = randomUUID();
    await this.db.transaction(async (client) => {
      const now = this.clock.now();
      const { rows } = await client.query<
        Pick<HoldRecord, 'id' | 'eventId' | 'totalCents' | 'currency' | 'flightHoldToken'>
      >(
        `UPDATE holds SET status = 'CHECKOUT', updated_at = $3
          WHERE id = $1 AND customer_id = $2 AND status = 'ACTIVE' AND expires_at > $3
        RETURNING id, event_id AS "eventId", total_cents AS "totalCents", currency,
                  flight_hold_token AS "flightHoldToken"`,
        [holdId, customer.id, now],
      );
      const hold = rows[0];
      if (!hold) {
        throw await this.checkoutRefusal(customer.id, holdId, now);
      }
      await this.bookings.insert(client, {
        id: bookingId,
        reference: newReference(),
        holdId,
        customerId: customer.id,
        eventId: hold.eventId,
        hasFlight: hold.flightHoldToken !== null,
        amountCents: hold.totalCents,
        currency: hold.currency,
        paymentToken,
      });
    });

    const booking = await this.saga.run(bookingId);
    await this.afterRun(booking);
    return toBookingView(booking);
  }

  async get(customerId: string, bookingId: string): Promise<BookingView> {
    const booking = await this.bookings.find(bookingId);
    if (!booking || booking.customerId !== customerId) {
      throw new DomainError(404, 'BOOKING_NOT_FOUND', 'Booking not found.');
    }
    return toBookingView(booking);
  }

  /** Resumes sagas whose executor stopped. Called periodically by the worker. */
  async recoverStale(limit = 20): Promise<number> {
    const now = this.clock.now();
    let recovered = 0;
    for (const id of await this.bookings.staleIds(now, limit)) {
      if (!(await this.bookings.claimLease(id, now))) {
        continue;
      }
      try {
        const booking = await this.saga.run(id);
        await this.afterRun(booking);
        recovered += 1;
      } catch (error) {
        this.logger.error(`Recovery of booking ${id} failed: ${(error as Error).message}`);
      }
    }
    return recovered;
  }

  private async afterRun(booking: BookingRecord): Promise<void> {
    if (booking.status !== 'CONFIRMED') {
      return;
    }
    try {
      await this.waitingRoom.complete(booking.eventId, booking.customerId);
    } catch (error) {
      this.logger.warn(`Could not free waiting-room slot: ${(error as Error).message}`);
    }
  }

  private async checkoutRefusal(
    customerId: string,
    holdId: string,
    now: Date,
  ): Promise<DomainError> {
    const hold = await this.holds.find(this.db, holdId);
    if (!hold || hold.customerId !== customerId) {
      return new DomainError(404, 'HOLD_NOT_FOUND', 'Hold not found.');
    }
    const live = await this.bookings.findLiveForHold(holdId);
    switch (hold.status) {
      case 'CHECKOUT':
        return new DomainError(
          409,
          'CHECKOUT_IN_PROGRESS',
          'Payment for this hold is already in progress.',
          [],
          {
            bookingId: live?.id ?? null,
          },
        );
      case 'CONVERTED':
        return new DomainError(
          409,
          'HOLD_ALREADY_BOOKED',
          'This hold has already been booked.',
          [],
          {
            bookingId: live?.id ?? null,
          },
        );
      case 'RELEASED':
      case 'FAILED':
        return new DomainError(
          409,
          'HOLD_RELEASED',
          'This hold was released. Start a new package to continue.',
        );
      case 'PENDING':
        if (hold.expiresAt > now) {
          return new DomainError(
            409,
            'CHECKOUT_IN_PROGRESS',
            'Your hold is still being set up. Try again in a moment.',
          );
        }
        return this.expired();
      default:
        return this.expired();
    }
  }

  private expired(): DomainError {
    return new DomainError(
      409,
      'HOLD_EXPIRED',
      'Your hold expired and the items were released. Start again to check availability.',
    );
  }
}
