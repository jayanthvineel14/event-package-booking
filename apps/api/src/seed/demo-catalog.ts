import type {
  AddOn,
  EventSession,
  OfferCode,
  PassProduct,
  PassTier,
  RaceEvent,
  RoomType,
  SaleWindow,
} from '../catalog/catalog.types.js';
import { addDays, nightsOfStay, parseIsoDate, toIsoDate, type IsoDate } from '../common/dates.js';

/**
 * Demo catalog for a Grand Prix night-race weekend in Las Vegas. All names are fictional and all
 * prices and capacities are sample data. Dates are derived from the seeding time so the demo
 * always describes an upcoming weekend with a pre-sale in progress.
 */
export interface CatalogData {
  event: RaceEvent;
  sessions: EventSession[];
  tiers: PassTier[];
  passProducts: (PassProduct & { capacity: number })[];
  roomTypes: (RoomType & { capacity: number })[];
  roomNights: { roomTypeId: string; night: IsoDate; rateCents: number }[];
  addOns: (AddOn & { capacity: number })[];
  saleWindows: SaleWindow[];
  offerCodes: OfferCode[];
}

export interface CatalogOptions {
  now: Date;
  eventId?: string;
  /** Race night (a Saturday). Defaults to the third Saturday of November at least 120 days out. */
  raceDay?: IsoDate;
  /** When general sale opens. Defaults to 30 days after `now`. */
  publicSaleOpensAt?: Date;
  /** Capacity overrides keyed by pass product, room type or add-on id. */
  capacities?: Record<string, number>;
}

export const DEMO_EVENT_ID = 'las-vegas-night-race';
export const DEMO_OFFER_CODE = 'NIGHTRACE-PARTNER';
const DAY_MS = 86_400_000;
/** Las Vegas observes Pacific Standard Time (UTC-8) in mid-November. */
const PST_OFFSET_HOURS = -8;

export function raceWeekendFor(now: Date): IsoDate {
  for (let year = now.getUTCFullYear(); ; year += 1) {
    const firstOfNovember = new Date(Date.UTC(year, 10, 1));
    const firstSaturday = 1 + ((6 - firstOfNovember.getUTCDay() + 7) % 7);
    const raceDay = new Date(Date.UTC(year, 10, firstSaturday + 14));
    if (raceDay.getTime() - now.getTime() >= 120 * DAY_MS) {
      return toIsoDate(raceDay);
    }
  }
}

function localTime(day: IsoDate, hours: number, minutes = 0): Date {
  return new Date(
    parseIsoDate(day).getTime() + ((hours - PST_OFFSET_HOURS) * 60 + minutes) * 60_000,
  );
}

export function buildCatalog(options: CatalogOptions): CatalogData {
  const eventId = options.eventId ?? DEMO_EVENT_ID;
  const raceDay = options.raceDay ?? raceWeekendFor(options.now);
  const thursday = addDays(raceDay, -2);
  const friday = addDays(raceDay, -1);
  const capacity = (id: string, fallback: number) => options.capacities?.[id] ?? fallback;
  const id = (suffix: string) => `${eventId}:${suffix}`;

  const event: RaceEvent = {
    id: eventId,
    name: 'Las Vegas Night Race Weekend',
    venue: 'Silver Mesa Resort & Casino',
    city: 'Las Vegas, NV',
    timeZone: 'America/Los_Angeles',
    firstDay: thursday,
    lastDay: raceDay,
    raceDay,
    currency: 'USD',
    destinationAirport: 'LAS',
    destinationCountry: 'US',
    waitingRoomEnabled: false,
    waitingRoomCapacity: 200,
    admissionTtlSeconds: 900,
  };

  const session = (
    key: string,
    kind: EventSession['kind'],
    name: string,
    day: IsoDate,
    start: [number, number],
    durationMinutes: number,
  ): EventSession => {
    const startsAt = localTime(day, start[0], start[1]);
    return {
      id: id(key),
      eventId,
      kind,
      name,
      eventDay: day,
      startsAt,
      endsAt: new Date(startsAt.getTime() + durationMinutes * 60_000),
    };
  };
  const sessions = [
    session('fp1', 'PRACTICE', 'Practice 1', thursday, [18, 30], 60),
    session('fp2', 'PRACTICE', 'Practice 2', thursday, [22, 0], 60),
    session('fp3', 'PRACTICE', 'Practice 3', friday, [18, 30], 60),
    session('quali', 'QUALIFYING', 'Qualifying', friday, [22, 0], 60),
    session('race', 'RACE', 'Race', raceDay, [22, 0], 120),
  ];

  const tier = (
    code: PassTier['code'],
    name: string,
    description: string,
    minAge: number | null,
    perCustomerLimit: number,
    sortOrder: number,
  ): PassTier => ({
    eventId,
    code,
    name,
    description,
    minAge,
    minorsRequireAdult: minAge === null,
    perCustomerLimit,
    sortOrder,
  });
  const tiers = [
    tier(
      'GENERAL_GRANDSTAND',
      'General Grandstand',
      'Reserved bench seating along the main straight.',
      null,
      8,
      1,
    ),
    tier(
      'PREMIUM_GRANDSTAND',
      'Premium Grandstand',
      'Covered seating facing the pit exit, with big-screen views.',
      null,
      6,
      2,
    ),
    tier(
      'HOSPITALITY_CLUB',
      'Hospitality Club',
      'Trackside lounge with chef-led dining and an open bar. Ages 21+.',
      21,
      4,
      3,
    ),
    tier(
      'PADDOCK_PRIVATE',
      'Paddock & Private Entry',
      'Private entrance, paddock walk and a dedicated host. Ages 21+.',
      21,
      2,
      4,
    ),
  ];

  const weekend = [thursday, friday, raceDay];
  const product = (
    key: string,
    tierCode: PassTier['code'],
    name: string,
    validDays: IsoDate[],
    priceCents: number,
    defaultCapacity: number,
  ) => ({
    id: id(key),
    eventId,
    tier: tierCode,
    name,
    validDays,
    priceCents,
    capacity: capacity(id(key), defaultCapacity),
  });
  const passProducts = [
    product('ga-3day', 'GENERAL_GRANDSTAND', 'General Grandstand, 3-day', weekend, 59_900, 600),
    product(
      'ga-race',
      'GENERAL_GRANDSTAND',
      'General Grandstand, race night',
      [raceDay],
      34_900,
      400,
    ),
    product(
      'premium-3day',
      'PREMIUM_GRANDSTAND',
      'Premium Grandstand, 3-day',
      weekend,
      129_900,
      300,
    ),
    product(
      'premium-race',
      'PREMIUM_GRANDSTAND',
      'Premium Grandstand, race night',
      [raceDay],
      79_900,
      200,
    ),
    product('club-3day', 'HOSPITALITY_CLUB', 'Hospitality Club, 3-day', weekend, 349_900, 120),
    product(
      'paddock-3day',
      'PADDOCK_PRIVATE',
      'Paddock & Private Entry, 3-day',
      weekend,
      899_900,
      40,
    ),
    product(
      'paddock-race',
      'PADDOCK_PRIVATE',
      'Paddock & Private Entry, race night',
      [raceDay],
      549_900,
      30,
    ),
  ];

  const room = (
    key: string,
    name: string,
    description: string,
    maxOccupancy: number,
    defaultCapacity: number,
  ) => ({
    id: id(key),
    eventId,
    name,
    description,
    maxOccupancy,
    capacity: capacity(id(key), defaultCapacity),
  });
  const roomTypes = [
    room('deluxe-king', 'Deluxe King', 'One king bed, sleeps 2.', 2, 120),
    room('two-queen', 'Two Queen', 'Two queen beds, sleeps 4.', 4, 100),
    room(
      'strip-suite',
      'Strip-View Suite',
      'Separate lounge and a view over the circuit, sleeps 4.',
      4,
      20,
    ),
  ];
  const baseRates: Record<string, number> = {
    [id('deluxe-king')]: 32_900,
    [id('two-queen')]: 37_900,
    [id('strip-suite')]: 89_900,
  };
  // Rooms are sold from the Tuesday before to the Sunday night after the race.
  const nights = nightsOfStay(addDays(raceDay, -4), addDays(raceDay, 2));
  const demandPercent = (night: IsoDate) =>
    night === friday || night === raceDay ? 160 : night === thursday ? 120 : 100;
  const roomNights = roomTypes.flatMap((type) =>
    nights.map((night) => ({
      roomTypeId: type.id,
      night,
      rateCents: Math.round(((baseRates[type.id] ?? 0) * demandPercent(night)) / 10_000) * 100,
    })),
  );

  const addOn = (
    key: string,
    kind: AddOn['kind'],
    name: string,
    description: string,
    unit: AddOn['unit'],
    maxQuantity: number,
    priceCents: number,
    defaultCapacity: number,
  ) => ({
    id: id(key),
    eventId,
    kind,
    name,
    description,
    unit,
    maxQuantity,
    priceCents,
    capacity: capacity(id(key), defaultCapacity),
  });
  const addOns = [
    addOn(
      'dining-credit',
      'DINING_CREDIT',
      'Resort dining credit, $150',
      'Spend at any resort restaurant during your stay.',
      'PER_BOOKING',
      3,
      15_000,
      2_000,
    ),
    addOn(
      'spa',
      'SPA',
      'Spa treatment, 60 minutes',
      'Massage or facial at the resort spa.',
      'PER_PERSON',
      10,
      22_500,
      150,
    ),
    addOn(
      'transfer',
      'AIRPORT_TRANSFER',
      'Round-trip airport transfer',
      'Private car between the airport and the resort.',
      'PER_PERSON',
      10,
      8_500,
      400,
    ),
  ];

  const publicOpens = options.publicSaleOpensAt ?? new Date(options.now.getTime() + 30 * DAY_MS);
  const salesClose = sessions[sessions.length - 1]?.endsAt ?? localTime(raceDay, 23, 59);
  const window = (
    key: string,
    name: string,
    audience: SaleWindow['audience'],
    minLoyaltyTier: SaleWindow['minLoyaltyTier'],
    startsAt: Date,
    endsAt: Date,
  ): SaleWindow => ({ id: id(key), eventId, name, audience, minLoyaltyTier, startsAt, endsAt });
  const saleWindows = [
    window(
      'loyalty-presale',
      'Loyalty pre-sale (Gold and above)',
      'LOYALTY',
      'GOLD',
      new Date(options.now.getTime() - 7 * DAY_MS),
      publicOpens,
    ),
    window(
      'partner-presale',
      'Partner pre-sale',
      'OFFER_CODE',
      null,
      new Date(options.now.getTime() - DAY_MS),
      publicOpens,
    ),
    window('general-sale', 'General sale', 'PUBLIC', null, publicOpens, salesClose),
  ].filter((w) => w.endsAt === null || w.endsAt > w.startsAt);

  const offerCodes: OfferCode[] = saleWindows.some((w) => w.id === id('partner-presale'))
    ? [
        {
          code:
            eventId === DEMO_EVENT_ID
              ? DEMO_OFFER_CODE
              : `${DEMO_OFFER_CODE}-${eventId.toUpperCase()}`,
          eventId,
          partnerName: 'Partner card programme',
          saleWindowId: id('partner-presale'),
          active: true,
        },
      ]
    : [];

  return {
    event,
    sessions,
    tiers,
    passProducts,
    roomTypes,
    roomNights,
    addOns,
    saleWindows,
    offerCodes,
  };
}
