import { Logger } from '@nestjs/common';
import type { Clock } from '../../common/clock.js';
import { PaymentDeclinedError, SupplierUnavailableError } from '../../suppliers/supplier.types.js';
import {
  isTerminal,
  type BookingFailureCode,
  type BookingPatch,
  type BookingRecord,
  type BookingStatus,
} from './booking-state.js';

/** Persists the saga. `transition` must be atomic and conditional on the current status. */
export interface BookingSagaStore {
  load(bookingId: string): Promise<BookingRecord>;
  transition(
    booking: BookingRecord,
    to: BookingStatus,
    patch: BookingPatch,
    detail?: string,
  ): Promise<BookingRecord>;
  recordError(bookingId: string, message: string): Promise<void>;
}

/**
 * The systems a booking touches. Every method must be idempotent for a given booking, because a
 * step can be retried after a timeout or re-run by the recovery worker after a crash.
 */
export interface BookingParticipants {
  authorizePayment(booking: BookingRecord): Promise<string>;
  confirmInventory(booking: BookingRecord): Promise<void>;
  confirmFlight(booking: BookingRecord): Promise<string>;
  capturePayment(booking: BookingRecord): Promise<void>;
  /** Puts the hold back to ACTIVE after a payment decline so the customer can retry. */
  restoreHold(booking: BookingRecord): Promise<void>;
  cancelFlight(booking: BookingRecord): Promise<void>;
  releaseInventory(booking: BookingRecord): Promise<void>;
  voidPayment(booking: BookingRecord): Promise<void>;
}

/** Thrown by a store when another executor moved the booking first. */
export class ConcurrentTransitionError extends Error {
  constructor(bookingId: string) {
    super(`Booking ${bookingId} was modified concurrently`);
    this.name = 'ConcurrentTransitionError';
  }
}

export interface SagaOptions {
  /** Attempts per step when the outcome is unknown (timeouts, 5xx). */
  maxAttempts: number;
  /** Delay before retry n (0-based); the last value repeats. */
  backoffMs: readonly number[];
}

const DEFAULT_OPTIONS: SagaOptions = { maxAttempts: 3, backoffMs: [200, 800] };
const MAX_STEPS_PER_RUN = 12;

/**
 * Orchestrates a booking: authorize payment, confirm passes and room-nights, confirm the flight,
 * capture payment. Each completed step is persisted before the next starts, so a crash resumes
 * from the last recorded state. A failure after authorization compensates in reverse order.
 */
export class BookingSaga {
  private readonly logger = new Logger(BookingSaga.name);
  private readonly options: SagaOptions;

  constructor(
    private readonly store: BookingSagaStore,
    private readonly participants: BookingParticipants,
    private readonly clock: Clock,
    options: Partial<SagaOptions> = {},
  ) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
  }

  async run(bookingId: string): Promise<BookingRecord> {
    let booking = await this.store.load(bookingId);
    for (let step = 0; step < MAX_STEPS_PER_RUN && !isTerminal(booking.status); step += 1) {
      try {
        if (booking.status === 'COMPENSATING') {
          const after = await this.compensate(booking);
          if (after.status === 'COMPENSATING') {
            // A compensation call failed; the recovery worker retries once the lease lapses.
            return after;
          }
          booking = after;
          continue;
        }
        booking = await this.forward(booking);
      } catch (error) {
        if (error instanceof ConcurrentTransitionError) {
          return this.store.load(bookingId);
        }
        booking = await this.fail(booking, error);
      }
    }
    return booking;
  }

  private async forward(booking: BookingRecord): Promise<BookingRecord> {
    const p = this.participants;
    switch (booking.status) {
      case 'STARTED': {
        const authorizationId = await this.attempt(() => p.authorizePayment(booking));
        return this.store.transition(booking, 'PAYMENT_AUTHORIZED', {
          paymentAuthorizationId: authorizationId,
        });
      }
      case 'PAYMENT_AUTHORIZED':
        await this.attempt(() => p.confirmInventory(booking));
        return this.store.transition(booking, 'INVENTORY_CONFIRMED', {
          inventoryConfirmedAt: this.clock.now(),
        });
      case 'INVENTORY_CONFIRMED':
        if (booking.hasFlight) {
          const recordLocator = await this.attempt(() => p.confirmFlight(booking));
          return this.store.transition(booking, 'FLIGHT_CONFIRMED', {
            flightRecordLocator: recordLocator,
          });
        }
        return this.captureAndConfirm(booking);
      case 'FLIGHT_CONFIRMED':
        return this.captureAndConfirm(booking);
      default:
        throw new Error(`No forward step from ${booking.status}`);
    }
  }

  private async captureAndConfirm(booking: BookingRecord): Promise<BookingRecord> {
    await this.attempt(() => this.participants.capturePayment(booking));
    const now = this.clock.now();
    return this.store.transition(booking, 'CONFIRMED', {
      paymentCapturedAt: now,
      completedAt: now,
    });
  }

  private async fail(booking: BookingRecord, error: unknown): Promise<BookingRecord> {
    const { code, message } = describeFailure(booking, error);
    this.logger.warn(`Booking ${booking.reference} failed at ${booking.status}: ${code}`);
    if (booking.status === 'STARTED') {
      // Nothing was committed yet; keep the hold so the customer can try another card.
      await this.participants.restoreHold(booking);
      return this.store.transition(
        booking,
        'FAILED',
        { failureCode: code, failureMessage: message, completedAt: this.clock.now() },
        code,
      );
    }
    return this.store.transition(
      booking,
      'COMPENSATING',
      { failureCode: code, failureMessage: message },
      code,
    );
  }

  /** Undo in reverse order of the forward steps. Every call is idempotent. */
  private async compensate(booking: BookingRecord): Promise<BookingRecord> {
    const p = this.participants;
    try {
      if (booking.hasFlight) {
        await this.attempt(() => p.cancelFlight(booking));
      }
      await this.attempt(() => p.releaseInventory(booking));
      if (booking.paymentAuthorizationId) {
        await this.attempt(() => p.voidPayment(booking));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Compensation for booking ${booking.reference} incomplete: ${message}`);
      await this.store.recordError(booking.id, message);
      return { ...booking, lastError: message };
    }
    return this.store.transition(
      booking,
      'FAILED',
      { completedAt: this.clock.now() },
      'compensated',
    );
  }

  private async attempt<T>(call: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await call();
      } catch (error) {
        if (!(error instanceof SupplierUnavailableError) || attempt >= this.options.maxAttempts) {
          throw error;
        }
        const delays = this.options.backoffMs;
        const delay = delays[Math.min(attempt - 1, delays.length - 1)] ?? 0;
        if (delay > 0) {
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }
  }
}

export function describeFailure(
  booking: Pick<BookingRecord, 'status' | 'hasFlight'>,
  error: unknown,
): { code: BookingFailureCode; message: string } {
  if (error instanceof PaymentDeclinedError) {
    return {
      code: 'PAYMENT_DECLINED',
      message: 'Your payment was declined. Your hold is still active, so you can try another card.',
    };
  }
  switch (booking.status) {
    case 'STARTED':
      return {
        code: 'PAYMENT_UNAVAILABLE',
        message:
          'We could not reach the payment provider. Your hold is still active; please retry.',
      };
    case 'PAYMENT_AUTHORIZED':
      return {
        code: 'INVENTORY_CONFIRMATION_FAILED',
        message: 'Your hold could not be confirmed. Any payment authorization has been voided.',
      };
    case 'INVENTORY_CONFIRMED':
      return booking.hasFlight
        ? {
            code: 'FLIGHT_CONFIRMATION_FAILED',
            message:
              'The airline could not confirm your flight. Nothing was charged and your selections were released.',
          }
        : {
            code: 'PAYMENT_CAPTURE_FAILED',
            message:
              'Payment could not be completed. Nothing was charged and your selections were released.',
          };
    default:
      return {
        code: 'PAYMENT_CAPTURE_FAILED',
        message:
          'Payment could not be completed. Your flight was cancelled, nothing was charged and your selections were released.',
      };
  }
}
