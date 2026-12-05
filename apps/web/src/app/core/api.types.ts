/** Shapes returned by the booking API. Amounts are integer cents; instants are ISO strings. */

export type PassTierCode =
  'GENERAL_GRANDSTAND' | 'PREMIUM_GRANDSTAND' | 'HOSPITALITY_CLUB' | 'PADDOCK_PRIVATE';
export type LoyaltyTier = 'NONE' | 'SILVER' | 'GOLD' | 'PLATINUM';
export type FareClass = 'Y' | 'W' | 'J';

export interface Customer {
  id: string;
  email: string;
  fullName: string;
  loyaltyTier: LoyaltyTier;
  role: 'CUSTOMER' | 'ADMIN';
  marketingOptIn: boolean;
}

export interface DemoAccount {
  email: string;
  fullName: string;
  loyaltyTier: LoyaltyTier;
  role: 'CUSTOMER' | 'ADMIN';
}

export interface RaceEvent {
  id: string;
  name: string;
  venue: string;
  city: string;
  timeZone: string;
  firstDay: string;
  lastDay: string;
  raceDay: string;
  currency: string;
  destinationAirport: string;
  waitingRoomEnabled: boolean;
}

export interface EventSession {
  id: string;
  kind: 'PRACTICE' | 'QUALIFYING' | 'RACE';
  name: string;
  eventDay: string;
  startsAt: string;
  endsAt: string;
}

export interface PassTier {
  code: PassTierCode;
  name: string;
  description: string;
  minAge: number | null;
  minorsRequireAdult: boolean;
  perCustomerLimit: number;
}

export interface PassProduct {
  id: string;
  tier: PassTierCode;
  name: string;
  validDays: string[];
  priceCents: number;
  available: number;
}

export interface RoomType {
  id: string;
  name: string;
  description: string;
  maxOccupancy: number;
  fromRateCents: number | null;
  firstNight: string | null;
  lastNight: string | null;
}

export interface AddOn {
  id: string;
  kind: 'DINING_CREDIT' | 'SPA' | 'AIRPORT_TRANSFER';
  name: string;
  description: string;
  unit: 'PER_PERSON' | 'PER_BOOKING';
  maxQuantity: number;
  priceCents: number;
  available: number;
}

export interface SaleWindow {
  id: string;
  name: string;
  audience: 'PUBLIC' | 'LOYALTY' | 'OFFER_CODE';
  minLoyaltyTier: LoyaltyTier | null;
  startsAt: string;
  endsAt: string | null;
}

export interface EventDetail {
  event: RaceEvent;
  sessions: EventSession[];
  passTiers: PassTier[];
  passProducts: PassProduct[];
  roomTypes: RoomType[];
  addOns: AddOn[];
  saleWindows: SaleWindow[];
  pricingPolicy: {
    resortFeeCentsPerRoomNight: number;
    roomTaxBps: number;
    bundlePassHotelBps: number;
    bundlePassHotelFlightBps: number;
  };
  rules: {
    adultAge: number;
    flightArrivalBufferMinutes: number;
    flightDepartureBufferMinutes: number;
    travelDocumentValidityMonths: number;
    holdTtlSeconds: number;
  };
}

export interface HotelOption {
  roomType: RoomType;
  nights: { night: string; rateCents: number | null; available: number }[];
  roomsAvailable: number;
  totalPerRoomCents: number | null;
}

export interface Airport {
  code: string;
  city: string;
  country: string;
  timeZone: string;
}

export interface FlightOffer {
  id: string;
  flightNumber: string;
  origin: string;
  originCountry: string;
  destination: string;
  destinationCountry: string;
  departAt: string;
  arriveAt: string;
  fares: { fareClass: FareClass; name: string; priceCents: number; seatsAvailable: number }[];
}

export interface TravellerRequest {
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  document?: { type: 'PASSPORT'; number: string; issuingCountry: string; expiresOn: string };
}

export interface PackageRequest {
  eventId: string;
  offerCode?: string;
  passes: { productId: string; quantity: number };
  hotel?: { roomTypeId: string; checkIn: string; checkOut: string; rooms: number };
  flight?: { outboundFlightId: string; returnFlightId: string; fareClass: FareClass };
  addOns: { addOnId: string; quantity: number }[];
  travellers: TravellerRequest[];
}

export interface Violation {
  code: string;
  message: string;
  field?: string;
}

export interface PriceLine {
  code: 'PASS' | 'ROOM' | 'FLIGHT' | 'ADD_ON' | 'BUNDLE_DISCOUNT' | 'RESORT_FEE' | 'ROOM_TAX';
  label: string;
  quantity: number;
  unitCents: number | null;
  amountCents: number;
}

export interface PriceBreakdown {
  currency: string;
  items: PriceLine[];
  discounts: PriceLine[];
  fees: PriceLine[];
  taxes: PriceLine[];
  subtotalCents: number;
  discountCents: number;
  feesCents: number;
  taxesCents: number;
  totalCents: number;
}

export interface Quote {
  valid: boolean;
  violations: Violation[];
  price: PriceBreakdown | null;
}

export interface Hold {
  id: string;
  status: 'PENDING' | 'ACTIVE' | 'CHECKOUT' | 'CONVERTED' | 'RELEASED' | 'EXPIRED' | 'FAILED';
  eventId: string;
  expiresAt: string;
  serverTime: string;
  partySize: number;
  price: PriceBreakdown;
  flight: { label: string } | null;
  travellers: { firstName: string; lastName: string }[];
}

export interface Booking {
  id: string;
  reference: string;
  status:
    | 'STARTED'
    | 'PAYMENT_AUTHORIZED'
    | 'INVENTORY_CONFIRMED'
    | 'FLIGHT_CONFIRMED'
    | 'CONFIRMED'
    | 'COMPENSATING'
    | 'FAILED';
  holdId: string;
  amountCents: number;
  currency: string;
  flightRecordLocator: string | null;
  failure: { code: string; message: string | null } | null;
}

export interface QueueStatus {
  eventId: string;
  waitingRoomEnabled: boolean;
  status: 'WAITING' | 'ADMITTED' | 'EXPIRED' | 'COMPLETED' | 'NOT_REQUIRED' | 'NOT_JOINED';
  position: number | null;
  admittedUntil: string | null;
  queueToken: string | null;
}

export interface InventoryRow {
  sku: string;
  kind: 'PASS' | 'ROOM_NIGHT' | 'ADD_ON';
  label: string;
  night: string | null;
  capacity: number;
  held: number;
  sold: number;
  available: number;
}

export interface AdminInventory {
  event: { id: string; name: string; waitingRoomEnabled: boolean };
  rows: InventoryRow[];
  holdsByStatus: Record<string, number>;
}

export interface WaitingRoomSettings {
  enabled: boolean;
  capacity: number;
  admissionTtlSeconds: number;
  entries: Record<'WAITING' | 'ADMITTED' | 'EXPIRED' | 'COMPLETED', number>;
}

export type MarketingSegment = 'ABANDONED_HOLD' | 'HOTEL_UPSELL' | 'LOYALTY_PRESALE';

export interface MarketingExport {
  id: string;
  segment: MarketingSegment;
  channel: 'EMAIL' | 'ADS';
  rowCount: number;
  sha256: string;
  createdAt: string;
}
