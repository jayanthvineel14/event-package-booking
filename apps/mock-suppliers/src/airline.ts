import { randomBytes } from 'node:crypto';
import {
  asRecord,
  asString,
  HttpError,
  json,
  requireHeader,
  type MockRequest,
  type MockResponse,
} from './http.js';
import type { Faults, IdempotencyStore } from './harness.js';

export const HUB = 'LAS';
export const FARE_CLASSES = ['Y', 'W', 'J'] as const;
export type FareClass = (typeof FARE_CLASSES)[number];

interface Airport {
  code: string;
  city: string;
  country: string;
  timeZone: string;
  /**
   * Standard-time offset used to turn local schedule times into instants. All these airports are on
   * standard time in mid-November, when the event runs; the mock does not model daylight saving.
   */
  utcOffsetHours: number;
}

export const AIRPORTS: Airport[] = [
  {
    code: 'LAS',
    city: 'Las Vegas',
    country: 'US',
    timeZone: 'America/Los_Angeles',
    utcOffsetHours: -8,
  },
  {
    code: 'LAX',
    city: 'Los Angeles',
    country: 'US',
    timeZone: 'America/Los_Angeles',
    utcOffsetHours: -8,
  },
  {
    code: 'SFO',
    city: 'San Francisco',
    country: 'US',
    timeZone: 'America/Los_Angeles',
    utcOffsetHours: -8,
  },
  {
    code: 'SEA',
    city: 'Seattle',
    country: 'US',
    timeZone: 'America/Los_Angeles',
    utcOffsetHours: -8,
  },
  {
    code: 'DFW',
    city: 'Dallas/Fort Worth',
    country: 'US',
    timeZone: 'America/Chicago',
    utcOffsetHours: -6,
  },
  { code: 'ORD', city: 'Chicago', country: 'US', timeZone: 'America/Chicago', utcOffsetHours: -6 },
  {
    code: 'JFK',
    city: 'New York',
    country: 'US',
    timeZone: 'America/New_York',
    utcOffsetHours: -5,
  },
  {
    code: 'YVR',
    city: 'Vancouver',
    country: 'CA',
    timeZone: 'America/Vancouver',
    utcOffsetHours: -8,
  },
  { code: 'YYZ', city: 'Toronto', country: 'CA', timeZone: 'America/Toronto', utcOffsetHours: -5 },
  {
    code: 'MEX',
    city: 'Mexico City',
    country: 'MX',
    timeZone: 'America/Mexico_City',
    utcOffsetHours: -6,
  },
  { code: 'LHR', city: 'London', country: 'GB', timeZone: 'Europe/London', utcOffsetHours: 0 },
];

/** Every route connects an airport to the hub. Flight numbers: base + 2*slot (+1 for the return). */
const ROUTES: Record<string, { minutes: number; economyCents: number; base: number }> = {
  LAX: { minutes: 70, economyCents: 12_900, base: 100 },
  SFO: { minutes: 100, economyCents: 15_900, base: 120 },
  SEA: { minutes: 150, economyCents: 18_900, base: 140 },
  DFW: { minutes: 185, economyCents: 21_900, base: 160 },
  ORD: { minutes: 240, economyCents: 25_900, base: 180 },
  JFK: { minutes: 330, economyCents: 32_900, base: 200 },
  YVR: { minutes: 165, economyCents: 27_900, base: 220 },
  YYZ: { minutes: 300, economyCents: 34_900, base: 240 },
  MEX: { minutes: 200, economyCents: 31_900, base: 260 },
  LHR: { minutes: 630, economyCents: 89_900, base: 280 },
};

/** Local departure times: three flights a day each way. The last return is a late red-eye. */
const OUTBOUND_SLOTS = ['07:00', '12:30', '18:15'];
const RETURN_SLOTS = ['08:00', '13:30', '23:30'];

const CABINS: Record<FareClass, { name: string; seats: number; multiplierPercent: number }> = {
  Y: { name: 'Economy', seats: 60, multiplierPercent: 100 },
  W: { name: 'Premium Economy', seats: 16, multiplierPercent: 160 },
  J: { name: 'Business', seats: 8, multiplierPercent: 320 },
};

interface ScheduledFlight {
  id: string;
  flightNumber: string;
  origin: Airport;
  destination: Airport;
  departAt: Date;
  arriveAt: Date;
  economyCents: number;
}

type HoldStatus = 'HELD' | 'CONFIRMED' | 'RELEASED' | 'EXPIRED' | 'CANCELLED';

interface Hold {
  token: string;
  reference: string;
  segments: { flightId: string; fareClass: FareClass }[];
  passengers: number;
  totalCents: number;
  status: HoldStatus;
  expiresAt: Date;
  recordLocator: string | null;
}

const airport = (code: string) => AIRPORTS.find((candidate) => candidate.code === code);

function fareCents(flight: ScheduledFlight, fareClass: FareClass): number {
  return Math.round((flight.economyCents * CABINS[fareClass].multiplierPercent) / 10_000) * 100;
}

/** Builds the scheduled flight for a flight id such as `MA241-20271121`. */
export function scheduledFlight(flightId: string): ScheduledFlight | null {
  const match = /^MA(\d{3})-(\d{4})(\d{2})(\d{2})$/.exec(flightId);
  if (!match) {
    return null;
  }
  const [, numberText, year, month, day] = match;
  if (!validDate(`${year}-${month}-${day}`)) {
    return null;
  }
  const number = Number(numberText);
  const entry = Object.entries(ROUTES).find(
    ([, route]) => number >= route.base && number < route.base + 6,
  );
  if (!entry) {
    return null;
  }
  const [code, route] = entry;
  const offset = number - route.base;
  const isReturn = offset % 2 === 1;
  const slot = Math.floor(offset / 2);
  const remote = airport(code);
  const hub = airport(HUB);
  const time = (isReturn ? RETURN_SLOTS : OUTBOUND_SLOTS)[slot];
  if (!remote || !hub || !time) {
    return null;
  }
  const origin = isReturn ? hub : remote;
  const destination = isReturn ? remote : hub;
  const [hours, minutes] = time.split(':').map(Number);
  const departAt = new Date(
    Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      (hours ?? 0) - origin.utcOffsetHours,
      minutes ?? 0,
    ),
  );
  return {
    id: flightId,
    flightNumber: `MA${numberText}`,
    origin,
    destination,
    departAt,
    arriveAt: new Date(departAt.getTime() + route.minutes * 60_000),
    economyCents: route.economyCents,
  };
}

function flightIdsFor(origin: string, destination: string, date: string): string[] {
  const remote = origin === HUB ? destination : origin;
  const route = ROUTES[remote];
  if (!route || (origin !== HUB && destination !== HUB) || origin === destination) {
    return [];
  }
  const isReturn = origin === HUB;
  const compact = date.replace(/-/g, '');
  return [0, 1, 2].map((slot) => `MA${route.base + slot * 2 + (isReturn ? 1 : 0)}-${compact}`);
}

function validDate(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

/** Mock airline: schedule, seat inventory per cabin, holds with expiry, ticketing and cancellation. */
export class Airline {
  private readonly seats = new Map<string, { held: number; sold: number }>();
  private readonly holds = new Map<string, Hold>();

  constructor(
    private readonly faults: Faults,
    private readonly idempotency: IdempotencyStore,
    private readonly now: () => Date,
    private readonly holdTtlSeconds: number,
  ) {}

  airports(): MockResponse {
    return json(
      200,
      AIRPORTS.map(({ code, city, country, timeZone }) => ({ code, city, country, timeZone })),
    );
  }

  search(request: MockRequest): MockResponse {
    const origin = (request.query.get('origin') ?? '').toUpperCase();
    const destination = (request.query.get('destination') ?? '').toUpperCase();
    const date = request.query.get('date');
    const passengers = Number(request.query.get('passengers') ?? '1');
    if (
      !airport(origin) ||
      !airport(destination) ||
      !validDate(date) ||
      !Number.isInteger(passengers) ||
      passengers < 1
    ) {
      throw new HttpError(
        400,
        'INVALID_SEARCH',
        'origin, destination, date (YYYY-MM-DD) and passengers are required',
      );
    }
    this.expireHolds();
    const offers = flightIdsFor(origin, destination, date)
      .map((id) => this.offer(id))
      .filter((offer) => offer !== null);
    return json(200, offers);
  }

  getFlight(request: MockRequest): MockResponse {
    this.expireHolds();
    const offer = this.offer(request.params['flightId'] ?? '');
    if (!offer) {
      throw new HttpError(404, 'FLIGHT_NOT_FOUND', 'No such flight');
    }
    return json(200, offer);
  }

  createHold(request: MockRequest): Promise<MockResponse> {
    const key = requireHeader(request, 'idempotency-key');
    return this.faults.apply('airline.hold', () =>
      this.idempotency.run('airline.hold', key, request.body, () => this.hold(request.body)),
    );
  }

  confirm(request: MockRequest): Promise<MockResponse> {
    const key = requireHeader(request, 'idempotency-key');
    const token = request.params['token'] ?? '';
    return this.faults.apply('airline.confirm', () =>
      this.idempotency.run('airline.confirm', key, { token }, () => this.ticket(token)),
    );
  }

  cancel(request: MockRequest): Promise<MockResponse> {
    const key = requireHeader(request, 'idempotency-key');
    const token = request.params['token'] ?? '';
    return this.faults.apply('airline.cancel', () =>
      this.idempotency.run('airline.cancel', key, { token }, () => this.cancelHold(token)),
    );
  }

  stats(): Record<HoldStatus, number> {
    this.expireHolds();
    const stats: Record<HoldStatus, number> = {
      HELD: 0,
      CONFIRMED: 0,
      RELEASED: 0,
      EXPIRED: 0,
      CANCELLED: 0,
    };
    for (const hold of this.holds.values()) {
      stats[hold.status] += 1;
    }
    return stats;
  }

  reset(): void {
    this.seats.clear();
    this.holds.clear();
  }

  private offer(flightId: string) {
    const flight = scheduledFlight(flightId);
    if (!flight) {
      return null;
    }
    return {
      id: flight.id,
      flightNumber: flight.flightNumber,
      origin: flight.origin.code,
      originCountry: flight.origin.country,
      destination: flight.destination.code,
      destinationCountry: flight.destination.country,
      departAt: flight.departAt.toISOString(),
      arriveAt: flight.arriveAt.toISOString(),
      fares: FARE_CLASSES.map((fareClass) => ({
        fareClass,
        name: CABINS[fareClass].name,
        priceCents: fareCents(flight, fareClass),
        seatsAvailable: this.available(flight.id, fareClass),
      })),
    };
  }

  private available(flightId: string, fareClass: FareClass): number {
    const used = this.seats.get(`${flightId}:${fareClass}`) ?? { held: 0, sold: 0 };
    return CABINS[fareClass].seats - used.held - used.sold;
  }

  private adjust(
    flightId: string,
    fareClass: FareClass,
    delta: { held?: number; sold?: number },
  ): void {
    const key = `${flightId}:${fareClass}`;
    const current = this.seats.get(key) ?? { held: 0, sold: 0 };
    this.seats.set(key, {
      held: current.held + (delta.held ?? 0),
      sold: current.sold + (delta.sold ?? 0),
    });
  }

  private hold(body: unknown): MockResponse {
    this.expireHolds();
    const input = asRecord(body);
    const passengers = Array.isArray(input['passengers']) ? input['passengers'] : [];
    const segments = Array.isArray(input['segments']) ? input['segments'].map(asRecord) : [];
    if (
      passengers.length < 1 ||
      passengers.length > 10 ||
      segments.length < 1 ||
      segments.length > 4
    ) {
      throw new HttpError(400, 'INVALID_HOLD', 'A hold needs 1-10 passengers and 1-4 segments');
    }
    for (const passenger of passengers.map(asRecord)) {
      if (typeof passenger['firstName'] !== 'string' || typeof passenger['lastName'] !== 'string') {
        throw new HttpError(400, 'INVALID_PASSENGER', 'Passenger names are required');
      }
    }
    const parsed = segments.map((segment) => {
      const flight = scheduledFlight(asString(segment['flightId']));
      const fareClass = segment['fareClass'];
      if (!flight || !FARE_CLASSES.includes(fareClass as FareClass)) {
        throw new HttpError(
          422,
          'INVALID_SEGMENT',
          `Unknown flight or fare class: ${String(segment['flightId'])}`,
        );
      }
      if (flight.departAt <= this.now()) {
        throw new HttpError(422, 'FLIGHT_DEPARTED', `${flight.flightNumber} has already departed`);
      }
      return { flight, fareClass: fareClass as FareClass };
    });
    for (const { flight, fareClass } of parsed) {
      if (this.available(flight.id, fareClass) < passengers.length) {
        throw new HttpError(
          409,
          'SOLD_OUT',
          `${flight.flightNumber} has no ${CABINS[fareClass].name} seats left`,
        );
      }
    }
    for (const { flight, fareClass } of parsed) {
      this.adjust(flight.id, fareClass, { held: passengers.length });
    }
    const hold: Hold = {
      token: `fh_${randomBytes(12).toString('hex')}`,
      reference: asString(input['reference']),
      segments: parsed.map(({ flight, fareClass }) => ({ flightId: flight.id, fareClass })),
      passengers: passengers.length,
      totalCents:
        parsed.reduce((sum, { flight, fareClass }) => sum + fareCents(flight, fareClass), 0) *
        passengers.length,
      status: 'HELD',
      expiresAt: new Date(this.now().getTime() + this.holdTtlSeconds * 1000),
      recordLocator: null,
    };
    this.holds.set(hold.token, hold);
    return json(201, {
      token: hold.token,
      expiresAt: hold.expiresAt.toISOString(),
      totalCents: hold.totalCents,
    });
  }

  private ticket(token: string): MockResponse {
    this.expireHolds();
    const hold = this.holds.get(token);
    if (!hold) {
      throw new HttpError(404, 'HOLD_NOT_FOUND', 'Unknown hold token');
    }
    if (hold.status === 'CONFIRMED') {
      return json(200, { recordLocator: hold.recordLocator });
    }
    if (hold.status !== 'HELD') {
      throw new HttpError(409, `HOLD_${hold.status}`, `Hold is ${hold.status.toLowerCase()}`);
    }
    for (const segment of hold.segments) {
      this.adjust(segment.flightId, segment.fareClass, {
        held: -hold.passengers,
        sold: hold.passengers,
      });
    }
    hold.status = 'CONFIRMED';
    hold.recordLocator = randomBytes(4).toString('hex').slice(0, 6).toUpperCase();
    return json(200, { recordLocator: hold.recordLocator });
  }

  private cancelHold(token: string): MockResponse {
    this.expireHolds();
    const hold = this.holds.get(token);
    if (!hold) {
      throw new HttpError(404, 'HOLD_NOT_FOUND', 'Unknown hold token');
    }
    if (hold.status === 'HELD') {
      for (const segment of hold.segments) {
        this.adjust(segment.flightId, segment.fareClass, { held: -hold.passengers });
      }
      hold.status = 'RELEASED';
    } else if (hold.status === 'CONFIRMED') {
      for (const segment of hold.segments) {
        this.adjust(segment.flightId, segment.fareClass, { sold: -hold.passengers });
      }
      hold.status = 'CANCELLED';
    }
    return json(200, { status: hold.status });
  }

  private expireHolds(): void {
    const now = this.now();
    for (const hold of this.holds.values()) {
      if (hold.status === 'HELD' && hold.expiresAt <= now) {
        for (const segment of hold.segments) {
          this.adjust(segment.flightId, segment.fareClass, { held: -hold.passengers });
        }
        hold.status = 'EXPIRED';
      }
    }
  }
}
