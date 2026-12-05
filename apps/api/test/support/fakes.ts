import { randomBytes } from 'node:crypto';
import { Clock } from '../../src/common/clock.js';
import type { IsoDate } from '../../src/common/dates.js';
import { EventPublisher } from '../../src/outbox/event-publisher.js';
import type { OutboxRecord } from '../../src/outbox/outbox.repository.js';
import {
  FlightSupplier,
  PaymentDeclinedError,
  PaymentGateway,
  SupplierRejectedError,
  SupplierUnavailableError,
  type Airport,
  type FlightHold,
  type FlightHoldRequest,
  type FlightOffer,
} from '../../src/suppliers/supplier.types.js';

export class FakeClock extends Clock {
  constructor(private current: Date) {
    super();
  }

  now(): Date {
    return new Date(this.current);
  }

  set(instant: Date): void {
    this.current = new Date(instant);
  }

  advanceSeconds(seconds: number): void {
    this.current = new Date(this.current.getTime() + seconds * 1000);
  }
}

interface Fault {
  times: number;
  error: () => Error;
  /** `after`: the call takes effect but the caller sees the error (a lost response). */
  phase: 'before' | 'after';
}

class FaultTable<Op extends string> {
  private readonly faults = new Map<Op, Fault>();

  set(operation: Op, error: () => Error, times: number, phase: Fault['phase']): void {
    this.faults.set(operation, { error, times, phase });
  }

  clear(): void {
    this.faults.clear();
  }

  async run<T>(operation: Op, work: () => T): Promise<T> {
    const fault = this.faults.get(operation);
    if (!fault || fault.times <= 0) {
      return work();
    }
    fault.times -= 1;
    if (fault.phase === 'after') {
      work();
    }
    return Promise.reject(fault.error());
  }
}

type SupplierOp = 'createHold' | 'confirmHold' | 'cancel';

interface SupplierHold {
  token: string;
  request: FlightHoldRequest;
  status: 'HELD' | 'CONFIRMED' | 'RELEASED' | 'CANCELLED' | 'EXPIRED';
  expiresAt: Date;
  totalCents: number;
  recordLocator: string | null;
}

export const FLIGHTS = {
  domesticOut: 'MA100-20271117',
  domesticBack: 'MA101-20271121',
  internationalOut: 'MA240-20271117',
  internationalBack: 'MA241-20271121',
} as const;

function fares(economyCents: number, seats: number): FlightOffer['fares'] {
  return [
    { fareClass: 'Y', name: 'Economy', priceCents: economyCents, seatsAvailable: seats },
    { fareClass: 'J', name: 'Business', priceCents: economyCents * 3, seatsAvailable: 8 },
  ];
}

/** In-memory airline with seat holds that expire on the fake clock, idempotency and fault injection. */
export class FakeFlightSupplier extends FlightSupplier {
  readonly holds = new Map<string, SupplierHold>();
  readonly calls: SupplierOp[] = [];
  readonly faults = new FaultTable<SupplierOp>();
  holdTtlSeconds = 900;
  private readonly offers = new Map<string, FlightOffer>();
  private readonly idempotent = new Map<string, unknown>();

  constructor(private readonly clock: Clock) {
    super();
    const add = (offer: FlightOffer) => this.offers.set(offer.id, offer);
    add({
      id: FLIGHTS.domesticOut,
      flightNumber: 'MA100',
      origin: 'LAX',
      originCountry: 'US',
      destination: 'LAS',
      destinationCountry: 'US',
      departAt: '2027-11-17T16:00:00.000Z',
      arriveAt: '2027-11-17T17:10:00.000Z',
      fares: fares(12_900, 60),
    });
    add({
      id: FLIGHTS.domesticBack,
      flightNumber: 'MA101',
      origin: 'LAS',
      originCountry: 'US',
      destination: 'LAX',
      destinationCountry: 'US',
      departAt: '2027-11-21T21:30:00.000Z',
      arriveAt: '2027-11-21T22:40:00.000Z',
      fares: fares(12_900, 60),
    });
    add({
      id: FLIGHTS.internationalOut,
      flightNumber: 'MA240',
      origin: 'YYZ',
      originCountry: 'CA',
      destination: 'LAS',
      destinationCountry: 'US',
      departAt: '2027-11-17T12:00:00.000Z',
      arriveAt: '2027-11-17T17:00:00.000Z',
      fares: fares(34_900, 60),
    });
    add({
      id: FLIGHTS.internationalBack,
      flightNumber: 'MA241',
      origin: 'LAS',
      originCountry: 'US',
      destination: 'YYZ',
      destinationCountry: 'CA',
      departAt: '2027-11-21T16:00:00.000Z',
      arriveAt: '2027-11-21T21:00:00.000Z',
      fares: fares(34_900, 60),
    });
  }

  failNext(
    operation: SupplierOp,
    error: () => Error,
    times = 1,
    phase: Fault['phase'] = 'before',
  ): void {
    this.faults.set(operation, error, times, phase);
  }

  holdFor(reference: string): SupplierHold | undefined {
    return [...this.holds.values()].find((hold) => hold.request.reference === reference);
  }

  airports(): Promise<Airport[]> {
    return Promise.resolve([
      { code: 'LAS', city: 'Las Vegas', country: 'US', timeZone: 'America/Los_Angeles' },
      { code: 'LAX', city: 'Los Angeles', country: 'US', timeZone: 'America/Los_Angeles' },
      { code: 'YYZ', city: 'Toronto', country: 'CA', timeZone: 'America/Toronto' },
    ]);
  }

  search(params: { origin: string; destination: string; date: IsoDate }): Promise<FlightOffer[]> {
    return Promise.resolve(
      [...this.offers.values()].filter(
        (offer) =>
          offer.origin === params.origin &&
          offer.destination === params.destination &&
          offer.departAt.startsWith(params.date),
      ),
    );
  }

  getFlight(flightId: string): Promise<FlightOffer | null> {
    return Promise.resolve(this.offers.get(flightId) ?? null);
  }

  createHold(request: FlightHoldRequest, key: string): Promise<FlightHold> {
    this.calls.push('createHold');
    return this.faults.run('createHold', () =>
      this.once(`hold:${key}`, () => {
        const total =
          request.segments.reduce((sum, segment) => {
            const fare = this.offers
              .get(segment.flightId)
              ?.fares.find((f) => f.fareClass === segment.fareClass);
            if (!fare) {
              throw new SupplierRejectedError('INVALID_SEGMENT', 'Unknown flight');
            }
            return sum + fare.priceCents;
          }, 0) * request.passengers.length;
        const hold: SupplierHold = {
          token: `fh_${randomBytes(8).toString('hex')}`,
          request,
          status: 'HELD',
          expiresAt: new Date(this.clock.now().getTime() + this.holdTtlSeconds * 1000),
          totalCents: total,
          recordLocator: null,
        };
        this.holds.set(hold.token, hold);
        return { token: hold.token, expiresAt: hold.expiresAt.toISOString(), totalCents: total };
      }),
    );
  }

  confirmHold(token: string, key: string): Promise<{ recordLocator: string }> {
    this.calls.push('confirmHold');
    return this.faults.run('confirmHold', () =>
      this.once(`confirm:${key}`, () => {
        const hold = this.live(token);
        if (hold.status === 'CONFIRMED' && hold.recordLocator) {
          return { recordLocator: hold.recordLocator };
        }
        if (hold.status !== 'HELD') {
          throw new SupplierRejectedError(`HOLD_${hold.status}`, `Hold is ${hold.status}`);
        }
        hold.status = 'CONFIRMED';
        hold.recordLocator = randomBytes(3).toString('hex').toUpperCase();
        return { recordLocator: hold.recordLocator };
      }),
    );
  }

  cancel(token: string, key: string): Promise<void> {
    this.calls.push('cancel');
    return this.faults.run('cancel', () =>
      this.once(`cancel:${key}`, () => {
        const hold = this.live(token);
        if (hold.status === 'HELD') {
          hold.status = 'RELEASED';
        } else if (hold.status === 'CONFIRMED') {
          hold.status = 'CANCELLED';
        }
      }),
    );
  }

  private live(token: string): SupplierHold {
    const hold = this.holds.get(token);
    if (!hold) {
      throw new SupplierRejectedError('HOLD_NOT_FOUND', 'Unknown hold');
    }
    if (hold.status === 'HELD' && hold.expiresAt <= this.clock.now()) {
      hold.status = 'EXPIRED';
    }
    return hold;
  }

  private once<T>(key: string, work: () => T): T {
    if (this.idempotent.has(key)) {
      return this.idempotent.get(key) as T;
    }
    const result = work();
    this.idempotent.set(key, result);
    return result;
  }
}

type PaymentOp = 'authorize' | 'capture' | 'void';

/** In-memory PSP with idempotency keys, a declining test token and fault injection. */
export class FakePaymentGateway extends PaymentGateway {
  readonly authorizations = new Map<
    string,
    { amountCents: number; status: 'AUTHORIZED' | 'CAPTURED' | 'VOIDED' | 'REFUNDED' }
  >();
  readonly calls: PaymentOp[] = [];
  readonly faults = new FaultTable<PaymentOp>();
  /** Effects actually applied, after idempotency de-duplication. */
  readonly effects: PaymentOp[] = [];
  private readonly idempotent = new Map<string, unknown>();

  failNext(
    operation: PaymentOp,
    error: () => Error,
    times = 1,
    phase: Fault['phase'] = 'before',
  ): void {
    this.faults.set(operation, error, times, phase);
  }

  authorize(
    request: { amountCents: number; paymentToken: string },
    key: string,
  ): Promise<{ authorizationId: string }> {
    this.calls.push('authorize');
    return this.faults.run('authorize', () =>
      this.once(`authorize:${key}`, () => {
        if (request.paymentToken === 'tok_declined') {
          throw new PaymentDeclinedError('insufficient_funds', 'Card declined');
        }
        const authorizationId = `auth_${randomBytes(6).toString('hex')}`;
        this.authorizations.set(authorizationId, {
          amountCents: request.amountCents,
          status: 'AUTHORIZED',
        });
        this.effects.push('authorize');
        return { authorizationId };
      }),
    );
  }

  capture(authorizationId: string, _amountCents: number, key: string): Promise<void> {
    this.calls.push('capture');
    return this.faults.run('capture', () =>
      this.once(`capture:${key}`, () => {
        const authorization = this.authorizations.get(authorizationId);
        if (authorization?.status !== 'AUTHORIZED') {
          throw new SupplierRejectedError('NOT_CAPTURABLE', 'Not capturable');
        }
        authorization.status = 'CAPTURED';
        this.effects.push('capture');
      }),
    );
  }

  void(authorizationId: string, key: string): Promise<void> {
    this.calls.push('void');
    return this.faults.run('void', () =>
      this.once(`void:${key}`, () => {
        const authorization = this.authorizations.get(authorizationId);
        if (!authorization) {
          throw new SupplierRejectedError('AUTHORIZATION_NOT_FOUND', 'Unknown authorization');
        }
        authorization.status = authorization.status === 'CAPTURED' ? 'REFUNDED' : 'VOIDED';
        this.effects.push('void');
      }),
    );
  }

  private once<T>(key: string, work: () => T): T {
    if (this.idempotent.has(key)) {
      const stored = this.idempotent.get(key);
      if (stored instanceof Error) {
        throw stored;
      }
      return stored as T;
    }
    try {
      const result = work();
      this.idempotent.set(key, result);
      return result;
    } catch (error) {
      // Like a real PSP, a decline is a final answer for that key.
      if (error instanceof PaymentDeclinedError) {
        this.idempotent.set(key, error);
      }
      throw error;
    }
  }
}

export class CollectingPublisher extends EventPublisher {
  readonly published: OutboxRecord[] = [];
  failuresLeft = 0;

  publish(record: OutboxRecord): Promise<void> {
    if (this.failuresLeft > 0) {
      this.failuresLeft -= 1;
      return Promise.reject(new Error('webhook unavailable'));
    }
    this.published.push(record);
    return Promise.resolve();
  }
}

export const unavailable = () => new SupplierUnavailableError('supplier timed out');
export const rejected =
  (code = 'HOLD_EXPIRED') =>
  () =>
    new SupplierRejectedError(code, 'rejected by supplier');
