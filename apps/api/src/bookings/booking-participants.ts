import { Injectable } from '@nestjs/common';
import { Clock } from '../common/clock.js';
import { Database } from '../database/database.js';
import { HoldsRepository } from '../holds/holds.repository.js';
import { InventoryRepository } from '../inventory/inventory.repository.js';
import { FlightSupplier, PaymentGateway } from '../suppliers/supplier.types.js';
import type { BookingParticipants } from './saga/booking-saga.js';
import type { BookingRecord } from './saga/booking-state.js';

/**
 * The saga's side effects. Supplier and PSP calls use idempotency keys derived from the booking
 * id; database steps are conditional on the hold's status. Repeating any step is harmless.
 */
@Injectable()
export class BookingParticipantsService implements BookingParticipants {
  constructor(
    private readonly db: Database,
    private readonly holds: HoldsRepository,
    private readonly inventory: InventoryRepository,
    private readonly supplier: FlightSupplier,
    private readonly payments: PaymentGateway,
    private readonly clock: Clock,
  ) {}

  async authorizePayment(booking: BookingRecord): Promise<string> {
    const { authorizationId } = await this.payments.authorize(
      {
        amountCents: booking.amountCents,
        currency: booking.currency,
        paymentToken: booking.paymentToken,
        reference: booking.reference,
      },
      `${booking.id}:authorize`,
    );
    return authorizationId;
  }

  /** Moves the hold's stock from held to sold. */
  async confirmInventory(booking: BookingRecord): Promise<void> {
    await this.db.transaction(async (client) => {
      const now = this.clock.now();
      const hold = await this.holds.transition(
        client,
        booking.holdId,
        ['CHECKOUT'],
        'CONVERTED',
        now,
        'BOOKED',
      );
      if (hold) {
        await this.inventory.commitHeld(
          client,
          await this.holds.items(client, booking.holdId),
          now,
        );
        return;
      }
      const current = await this.holds.find(client, booking.holdId);
      if (current?.status !== 'CONVERTED') {
        throw new Error(
          `Hold ${booking.holdId} is ${current?.status ?? 'missing'}, expected CHECKOUT`,
        );
      }
    });
  }

  async confirmFlight(booking: BookingRecord): Promise<string> {
    const token = await this.flightToken(booking);
    const { recordLocator } = await this.supplier.confirmHold(
      token,
      `${booking.id}:flight-confirm`,
    );
    return recordLocator;
  }

  async capturePayment(booking: BookingRecord): Promise<void> {
    if (!booking.paymentAuthorizationId) {
      throw new Error(`Booking ${booking.id} has no authorization to capture`);
    }
    await this.payments.capture(
      booking.paymentAuthorizationId,
      booking.amountCents,
      `${booking.id}:capture`,
    );
  }

  async restoreHold(booking: BookingRecord): Promise<void> {
    await this.holds.transition(this.db, booking.holdId, ['CHECKOUT'], 'ACTIVE', this.clock.now());
  }

  async cancelFlight(booking: BookingRecord): Promise<void> {
    const token = await this.flightToken(booking);
    await this.supplier.cancel(token, `${booking.id}:flight-cancel`);
  }

  /** Returns stock whether it was still held (CHECKOUT) or already sold (CONVERTED). */
  async releaseInventory(booking: BookingRecord): Promise<void> {
    await this.db.transaction(async (client) => {
      const now = this.clock.now();
      const sold = await this.holds.transition(
        client,
        booking.holdId,
        ['CONVERTED'],
        'RELEASED',
        now,
        'BOOKING_FAILED',
      );
      const held = sold
        ? null
        : await this.holds.transition(
            client,
            booking.holdId,
            ['CHECKOUT'],
            'RELEASED',
            now,
            'BOOKING_FAILED',
          );
      if (!sold && !held) {
        return;
      }
      const items = await this.holds.items(client, booking.holdId);
      if (sold) {
        await this.inventory.releaseSold(client, items, now);
      } else {
        await this.inventory.releaseHeld(client, items, now);
      }
      await this.holds.releaseClaims(client, booking.holdId);
    });
  }

  async voidPayment(booking: BookingRecord): Promise<void> {
    if (booking.paymentAuthorizationId) {
      await this.payments.void(booking.paymentAuthorizationId, `${booking.id}:void`);
    }
  }

  private async flightToken(booking: BookingRecord): Promise<string> {
    const hold = await this.holds.find(this.db, booking.holdId);
    if (!hold?.flightHoldToken) {
      throw new Error(`Hold ${booking.holdId} has no airline hold`);
    }
    return hold.flightHoldToken;
  }
}
