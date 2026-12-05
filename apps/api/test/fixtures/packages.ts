import type { PackageRulePolicy } from '../../src/config/app-config.js';
import type { IsoDate } from '../../src/common/dates.js';
import type { ResolvedPackage, TravellerInput } from '../../src/packages/package.types.js';
import { buildCatalog } from '../../src/seed/demo-catalog.js';
import type { FlightOffer } from '../../src/suppliers/supplier.types.js';

/** Race night is Saturday 2027-11-20; sessions run Thursday 18 to Saturday 20 November (PST). */
export const FIXTURE_NOW = new Date('2027-06-01T12:00:00Z');
export const catalog = buildCatalog({
  now: FIXTURE_NOW,
  raceDay: '2027-11-20',
  publicSaleOpensAt: new Date('2027-05-01T00:00:00Z'),
});

export const rulePolicy: PackageRulePolicy = {
  adultAge: 18,
  flightArrivalBufferMinutes: 120,
  flightDepartureBufferMinutes: 60,
  travelDocumentValidityMonths: 6,
};

const find = <T extends { id: string }>(items: T[], suffix: string): T => {
  const item = items.find((candidate) => candidate.id.endsWith(`:${suffix}`));
  if (!item) {
    throw new Error(`No catalog item ${suffix}`);
  }
  return item;
};

export const product = (suffix: string) => find(catalog.passProducts, suffix);
export const roomType = (suffix: string) => find(catalog.roomTypes, suffix);
export const addOn = (suffix: string) => find(catalog.addOns, suffix);
export const tierOf = (code: string) => {
  const tier = catalog.tiers.find((candidate) => candidate.code === code);
  if (!tier) {
    throw new Error(`No tier ${code}`);
  }
  return tier;
};

export function adult(
  firstName = 'Alex',
  lastName = 'Morgan',
  dateOfBirth: IsoDate = '1985-03-14',
): TravellerInput {
  return { firstName, lastName, dateOfBirth };
}

export function withPassport(traveller: TravellerInput, expiresOn: IsoDate): TravellerInput {
  return {
    ...traveller,
    document: { type: 'PASSPORT', number: 'AB123456', issuingCountry: 'CA', expiresOn },
  };
}

export function hotel(
  checkIn: IsoDate,
  checkOut: IsoDate,
  rooms = 1,
  room = 'two-queen',
): NonNullable<ResolvedPackage['hotel']> {
  const type = roomType(room);
  return {
    roomType: type,
    checkIn,
    checkOut,
    rooms,
    nights: catalog.roomNights
      .filter(
        (night) => night.roomTypeId === type.id && night.night >= checkIn && night.night < checkOut,
      )
      .map((night) => ({ ...night, sku: `ROOM:${type.id}:${night.night}` })),
  };
}

export function offer(
  overrides: Partial<FlightOffer> & Pick<FlightOffer, 'departAt' | 'arriveAt'>,
): FlightOffer {
  return {
    id: 'MA241-20271117',
    flightNumber: 'MA241',
    origin: 'LAX',
    originCountry: 'US',
    destination: 'LAS',
    destinationCountry: 'US',
    fares: [
      { fareClass: 'Y', name: 'Economy', priceCents: 12_900, seatsAvailable: 40 },
      { fareClass: 'J', name: 'Business', priceCents: 41_300, seatsAvailable: 4 },
    ],
    ...overrides,
  };
}

/** Round trip LAX-LAS arriving Wednesday and leaving Sunday: valid for every pass. */
export function roundTrip(
  overrides: { outbound?: Partial<FlightOffer>; inbound?: Partial<FlightOffer> } = {},
) {
  return {
    outbound: offer({
      departAt: '2027-11-17T16:00:00.000Z',
      arriveAt: '2027-11-17T17:10:00.000Z',
      ...overrides.outbound,
    }),
    inbound: offer({
      id: 'MA101-20271121',
      flightNumber: 'MA101',
      origin: 'LAS',
      originCountry: 'US',
      destination: 'LAX',
      destinationCountry: 'US',
      departAt: '2027-11-21T21:30:00.000Z',
      arriveAt: '2027-11-21T22:40:00.000Z',
      ...overrides.inbound,
    }),
    fareClass: 'Y' as const,
    international: false,
  };
}

export function resolved(overrides: Partial<ResolvedPackage> = {}): ResolvedPackage {
  const passProduct = overrides.passProduct ?? product('premium-3day');
  return {
    event: catalog.event,
    sessions: catalog.sessions,
    tier: tierOf(passProduct.tier),
    passProduct,
    passQuantity: overrides.travellers?.length ?? 2,
    hotel: null,
    flight: null,
    addOns: [],
    travellers: [adult(), adult('Sam', 'Rivera', '1990-07-01')],
    offerCode: null,
    ...overrides,
  };
}
