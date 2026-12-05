import type { IsoDate } from '../common/dates.js';

export const FARE_CLASSES = ['Y', 'W', 'J'] as const;
export type FareClass = (typeof FARE_CLASSES)[number];

export interface FareOption {
  fareClass: FareClass;
  name: string;
  /** Price per passenger for this flight, in cents. */
  priceCents: number;
  seatsAvailable: number;
}

export interface FlightOffer {
  id: string;
  flightNumber: string;
  origin: string;
  originCountry: string;
  destination: string;
  destinationCountry: string;
  /** ISO-8601 instants. */
  departAt: string;
  arriveAt: string;
  fares: FareOption[];
}

export interface Airport {
  code: string;
  city: string;
  country: string;
  /** IANA time zone, so clients can show local departure and arrival times. */
  timeZone: string;
}

export interface SupplierPassenger {
  firstName: string;
  lastName: string;
  dateOfBirth: IsoDate;
  document?: { number: string; issuingCountry: string; expiresOn: IsoDate };
}

export interface FlightHoldRequest {
  reference: string;
  segments: { flightId: string; fareClass: FareClass }[];
  passengers: SupplierPassenger[];
}

export interface FlightHold {
  token: string;
  expiresAt: string;
  totalCents: number;
}

/** The supplier answered and said no (sold out, hold expired, unknown token). Not retryable. */
export class SupplierRejectedError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SupplierRejectedError';
  }
}

/** The supplier could not be reached or failed; the outcome of the call is unknown. */
export class SupplierUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SupplierUnavailableError';
  }
}

export class PaymentDeclinedError extends Error {
  constructor(
    readonly declineCode: string,
    message: string,
  ) {
    super(message);
    this.name = 'PaymentDeclinedError';
  }
}

/** Airline supplier port. Every mutating call carries an idempotency key. */
export abstract class FlightSupplier {
  abstract airports(): Promise<Airport[]>;
  abstract search(params: {
    origin: string;
    destination: string;
    date: IsoDate;
    passengers: number;
  }): Promise<FlightOffer[]>;
  abstract getFlight(flightId: string): Promise<FlightOffer | null>;
  abstract createHold(request: FlightHoldRequest, idempotencyKey: string): Promise<FlightHold>;
  abstract confirmHold(token: string, idempotencyKey: string): Promise<{ recordLocator: string }>;
  /** Cancels the ticketed booking made from a hold, or releases the hold if not yet confirmed. */
  abstract cancel(token: string, idempotencyKey: string): Promise<void>;
}

/** Payment service provider port. Every call carries an idempotency key. */
export abstract class PaymentGateway {
  abstract authorize(
    request: { amountCents: number; currency: string; paymentToken: string; reference: string },
    idempotencyKey: string,
  ): Promise<{ authorizationId: string }>;
  abstract capture(
    authorizationId: string,
    amountCents: number,
    idempotencyKey: string,
  ): Promise<void>;
  /** Voids an authorization, or refunds it if it had already been captured. */
  abstract void(authorizationId: string, idempotencyKey: string): Promise<void>;
}
