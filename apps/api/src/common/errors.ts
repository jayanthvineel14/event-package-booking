/** Reason codes attached to individual rule violations. Each one is documented in the README. */
export type ViolationCode =
  // Package composition
  | 'CATALOG_ITEM_NOT_FOUND'
  | 'PARTY_SIZE_MISMATCH'
  | 'DUPLICATE_TRAVELLER'
  | 'HOTEL_DATES_INVALID'
  | 'HOTEL_DATES_UNAVAILABLE'
  | 'HOTEL_MUST_COVER_RACE_NIGHT'
  | 'PASS_DAYS_OUTSIDE_STAY'
  | 'ROOM_OCCUPANCY_EXCEEDED'
  | 'ROOM_COUNT_EXCEEDS_PARTY'
  | 'FLIGHT_NOT_FOUND'
  | 'FLIGHT_ROUTE_INVALID'
  | 'FLIGHT_ARRIVES_TOO_LATE'
  | 'FLIGHT_DEPARTS_TOO_EARLY'
  | 'FLIGHT_SEATS_UNAVAILABLE'
  | 'ADDON_DUPLICATED'
  | 'ADDON_QUANTITY_INVALID'
  // Customer and traveller eligibility
  | 'DATE_OF_BIRTH_INVALID'
  | 'AGE_RESTRICTED'
  | 'MINOR_REQUIRES_ADULT'
  | 'TRAVEL_DOCUMENT_REQUIRED'
  | 'TRAVEL_DOCUMENT_EXPIRES_TOO_SOON'
  | 'SALE_NOT_OPEN'
  | 'PRESALE_ACCESS_REQUIRED'
  | 'OFFER_CODE_INVALID'
  | 'PURCHASE_LIMIT_EXCEEDED'
  | 'DUPLICATE_BOOKING'
  // Availability (reported by quotes before anything is reserved)
  | 'INSUFFICIENT_INVENTORY'
  // Request validation
  | 'INVALID_FIELD';

export interface Violation {
  code: ViolationCode;
  message: string;
  /** JSON path of the offending input, e.g. `travellers.1.dateOfBirth`. */
  field?: string;
}

/** Top-level error codes returned in `error.code`. */
export type ErrorCode =
  | 'VALIDATION_FAILED'
  | 'PACKAGE_REJECTED'
  | 'SOLD_OUT'
  | 'ACTIVE_HOLD_EXISTS'
  | 'HOLD_NOT_FOUND'
  | 'HOLD_EXPIRED'
  | 'HOLD_RELEASED'
  | 'HOLD_ALREADY_BOOKED'
  | 'CHECKOUT_IN_PROGRESS'
  | 'BOOKING_NOT_FOUND'
  | 'FLIGHT_UNAVAILABLE'
  | 'SUPPLIER_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'QUEUE_TOKEN_REQUIRED'
  | 'QUEUE_NOT_ADMITTED'
  | 'QUEUE_ADMISSION_EXPIRED'
  | 'IDEMPOTENCY_KEY_REQUIRED'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'REQUEST_IN_PROGRESS'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CAPACITY_BELOW_COMMITTED'
  | 'INTERNAL_ERROR';

export interface ErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    violations?: Violation[];
    details?: Record<string, unknown>;
  };
}

/** An expected business outcome that maps to an HTTP status and a stable error code. */
export class DomainError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly violations: Violation[] = [],
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'DomainError';
  }

  toBody(): ErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.violations.length > 0 ? { violations: this.violations } : {}),
        ...(Object.keys(this.details).length > 0 ? { details: this.details } : {}),
      },
    };
  }
}

export function packageRejected(violations: Violation[]): DomainError {
  const summary =
    violations.length === 1
      ? (violations[0]?.message ?? 'The package cannot be booked.')
      : `The package cannot be booked: ${violations.length} problems need attention.`;
  return new DomainError(422, 'PACKAGE_REJECTED', summary, violations);
}

/** Replays a stored error response for an idempotent retry. */
export class ReplayedErrorResponse extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super('Replayed error response');
  }
}
