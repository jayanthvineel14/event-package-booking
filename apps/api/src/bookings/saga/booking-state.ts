/**
 * Booking saga state machine.
 *
 *   STARTED -> PAYMENT_AUTHORIZED -> INVENTORY_CONFIRMED -> FLIGHT_CONFIRMED -> CONFIRMED
 *                                                       \-----------------------/ (no flight)
 *   Any forward state after STARTED -> COMPENSATING -> FAILED
 *   STARTED -> FAILED (payment declined before anything was committed; the hold is kept)
 */
export const BOOKING_STATUSES = [
  'STARTED',
  'PAYMENT_AUTHORIZED',
  'INVENTORY_CONFIRMED',
  'FLIGHT_CONFIRMED',
  'CONFIRMED',
  'COMPENSATING',
  'FAILED',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

const TRANSITIONS: Record<BookingStatus, readonly BookingStatus[]> = {
  STARTED: ['PAYMENT_AUTHORIZED', 'FAILED'],
  PAYMENT_AUTHORIZED: ['INVENTORY_CONFIRMED', 'COMPENSATING'],
  INVENTORY_CONFIRMED: ['FLIGHT_CONFIRMED', 'CONFIRMED', 'COMPENSATING'],
  FLIGHT_CONFIRMED: ['CONFIRMED', 'COMPENSATING'],
  COMPENSATING: ['FAILED'],
  CONFIRMED: [],
  FAILED: [],
};

export type BookingFailureCode =
  | 'PAYMENT_DECLINED'
  | 'PAYMENT_UNAVAILABLE'
  | 'INVENTORY_CONFIRMATION_FAILED'
  | 'FLIGHT_CONFIRMATION_FAILED'
  | 'PAYMENT_CAPTURE_FAILED';

export class IllegalTransitionError extends Error {
  constructor(
    readonly from: BookingStatus,
    readonly to: BookingStatus,
  ) {
    super(`Illegal booking transition ${from} -> ${to}`);
    this.name = 'IllegalTransitionError';
  }
}

export function canTransition(from: BookingStatus, to: BookingStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: BookingStatus, to: BookingStatus): void {
  if (!canTransition(from, to)) {
    throw new IllegalTransitionError(from, to);
  }
}

export function isTerminal(status: BookingStatus): boolean {
  return TRANSITIONS[status].length === 0;
}

export interface BookingRecord {
  id: string;
  reference: string;
  holdId: string;
  customerId: string;
  eventId: string;
  status: BookingStatus;
  hasFlight: boolean;
  amountCents: number;
  currency: string;
  paymentToken: string;
  paymentAuthorizationId: string | null;
  paymentCapturedAt: Date | null;
  inventoryConfirmedAt: Date | null;
  flightRecordLocator: string | null;
  failureCode: BookingFailureCode | null;
  failureMessage: string | null;
  attempts: number;
  lastError: string | null;
  leaseUntil: Date;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

export type BookingPatch = Partial<
  Pick<
    BookingRecord,
    | 'paymentAuthorizationId'
    | 'paymentCapturedAt'
    | 'inventoryConfirmedAt'
    | 'flightRecordLocator'
    | 'failureCode'
    | 'failureMessage'
    | 'completedAt'
  >
>;
