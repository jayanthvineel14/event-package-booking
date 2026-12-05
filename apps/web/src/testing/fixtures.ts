import type { EventDetail, FlightOffer, Hold, PriceBreakdown } from '../app/core/api.types';

/** A small but realistic event, shaped like GET /api/events/:id. */
export function eventDetail(): EventDetail {
  return {
    event: {
      id: 'lvnr',
      name: 'Las Vegas Night Race Weekend',
      venue: 'Silver Mesa Resort & Casino',
      city: 'Las Vegas, NV',
      timeZone: 'America/Los_Angeles',
      firstDay: '2027-11-18',
      lastDay: '2027-11-20',
      raceDay: '2027-11-20',
      currency: 'USD',
      destinationAirport: 'LAS',
      waitingRoomEnabled: false,
    },
    sessions: [
      {
        id: 'fp1',
        kind: 'PRACTICE',
        name: 'Practice 1',
        eventDay: '2027-11-18',
        startsAt: '2027-11-19T02:30:00.000Z',
        endsAt: '2027-11-19T03:30:00.000Z',
      },
      {
        id: 'race',
        kind: 'RACE',
        name: 'Race',
        eventDay: '2027-11-20',
        startsAt: '2027-11-21T06:00:00.000Z',
        endsAt: '2027-11-21T08:00:00.000Z',
      },
    ],
    passTiers: [
      {
        code: 'PREMIUM_GRANDSTAND',
        name: 'Premium Grandstand',
        description: 'Covered seating.',
        minAge: null,
        minorsRequireAdult: true,
        perCustomerLimit: 6,
      },
      {
        code: 'HOSPITALITY_CLUB',
        name: 'Hospitality Club',
        description: 'Lounge. Ages 21+.',
        minAge: 21,
        minorsRequireAdult: false,
        perCustomerLimit: 4,
      },
    ],
    passProducts: [
      {
        id: 'premium-3day',
        tier: 'PREMIUM_GRANDSTAND',
        name: 'Premium Grandstand, 3-day',
        validDays: ['2027-11-18', '2027-11-19', '2027-11-20'],
        priceCents: 129_900,
        available: 300,
      },
      {
        id: 'club-3day',
        tier: 'HOSPITALITY_CLUB',
        name: 'Hospitality Club, 3-day',
        validDays: ['2027-11-18', '2027-11-19', '2027-11-20'],
        priceCents: 349_900,
        available: 3,
      },
    ],
    roomTypes: [
      {
        id: 'two-queen',
        name: 'Two Queen',
        description: 'Sleeps 4.',
        maxOccupancy: 4,
        fromRateCents: 37_900,
        firstNight: '2027-11-16',
        lastNight: '2027-11-21',
      },
    ],
    addOns: [
      {
        id: 'spa',
        kind: 'SPA',
        name: 'Spa treatment',
        description: '60 minutes.',
        unit: 'PER_PERSON',
        maxQuantity: 10,
        priceCents: 22_500,
        available: 150,
      },
      {
        id: 'dining',
        kind: 'DINING_CREDIT',
        name: 'Dining credit',
        description: '$150.',
        unit: 'PER_BOOKING',
        maxQuantity: 3,
        priceCents: 15_000,
        available: 2000,
      },
    ],
    saleWindows: [
      {
        id: 'public',
        name: 'General sale',
        audience: 'PUBLIC',
        minLoyaltyTier: null,
        startsAt: '2027-01-01T00:00:00.000Z',
        endsAt: null,
      },
    ],
    pricingPolicy: {
      resortFeeCentsPerRoomNight: 4_500,
      roomTaxBps: 1_200,
      bundlePassHotelBps: 500,
      bundlePassHotelFlightBps: 800,
    },
    rules: {
      adultAge: 18,
      flightArrivalBufferMinutes: 120,
      flightDepartureBufferMinutes: 60,
      travelDocumentValidityMonths: 6,
      holdTtlSeconds: 600,
    },
  };
}

export function flightOffer(overrides: Partial<FlightOffer> = {}): FlightOffer {
  return {
    id: 'MA240-20271117',
    flightNumber: 'MA240',
    origin: 'YYZ',
    originCountry: 'CA',
    destination: 'LAS',
    destinationCountry: 'US',
    departAt: '2027-11-17T12:00:00.000Z',
    arriveAt: '2027-11-17T17:00:00.000Z',
    fares: [{ fareClass: 'Y', name: 'Economy', priceCents: 34_900, seatsAvailable: 60 }],
    ...overrides,
  };
}

export function price(totalCents = 259_800): PriceBreakdown {
  return {
    currency: 'USD',
    items: [
      {
        code: 'PASS',
        label: 'Premium Grandstand, 3-day',
        quantity: 2,
        unitCents: 129_900,
        amountCents: 259_800,
      },
    ],
    discounts: [],
    fees: [],
    taxes: [],
    subtotalCents: 259_800,
    discountCents: 0,
    feesCents: 0,
    taxesCents: 0,
    totalCents,
  };
}

export function hold(overrides: Partial<Hold> = {}): Hold {
  return {
    id: '7f1c2a4e-1111-4c1d-9a2b-0c3d4e5f6a7b',
    status: 'ACTIVE',
    eventId: 'lvnr',
    expiresAt: '2027-06-01T12:10:00.000Z',
    serverTime: '2027-06-01T12:00:00.000Z',
    partySize: 2,
    price: price(),
    flight: null,
    travellers: [
      { firstName: 'Alex', lastName: 'Morgan' },
      { firstName: 'Sam', lastName: 'Rivera' },
    ],
    ...overrides,
  };
}
