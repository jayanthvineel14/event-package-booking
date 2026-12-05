import type { IsoDate } from '../common/dates.js';

export const PASS_TIERS = [
  'GENERAL_GRANDSTAND',
  'PREMIUM_GRANDSTAND',
  'HOSPITALITY_CLUB',
  'PADDOCK_PRIVATE',
] as const;
export type PassTierCode = (typeof PASS_TIERS)[number];

export const LOYALTY_TIERS = ['NONE', 'SILVER', 'GOLD', 'PLATINUM'] as const;
export type LoyaltyTier = (typeof LOYALTY_TIERS)[number];

export function loyaltyRank(tier: LoyaltyTier): number {
  return LOYALTY_TIERS.indexOf(tier);
}

export interface RaceEvent {
  id: string;
  name: string;
  venue: string;
  city: string;
  timeZone: string;
  firstDay: IsoDate;
  lastDay: IsoDate;
  raceDay: IsoDate;
  currency: string;
  destinationAirport: string;
  destinationCountry: string;
  waitingRoomEnabled: boolean;
  waitingRoomCapacity: number;
  admissionTtlSeconds: number;
}

export type SessionKind = 'PRACTICE' | 'QUALIFYING' | 'RACE';

export interface EventSession {
  id: string;
  eventId: string;
  kind: SessionKind;
  name: string;
  eventDay: IsoDate;
  startsAt: Date;
  endsAt: Date;
}

export interface PassTier {
  eventId: string;
  code: PassTierCode;
  name: string;
  description: string;
  minAge: number | null;
  minorsRequireAdult: boolean;
  perCustomerLimit: number;
  sortOrder: number;
}

export interface PassProduct {
  id: string;
  eventId: string;
  tier: PassTierCode;
  name: string;
  validDays: IsoDate[];
  priceCents: number;
}

export interface RoomType {
  id: string;
  eventId: string;
  name: string;
  description: string;
  maxOccupancy: number;
}

export interface RoomNight {
  roomTypeId: string;
  night: IsoDate;
  rateCents: number;
  sku: string;
}

export type AddOnKind = 'DINING_CREDIT' | 'SPA' | 'AIRPORT_TRANSFER';
export type AddOnUnit = 'PER_PERSON' | 'PER_BOOKING';

export interface AddOn {
  id: string;
  eventId: string;
  kind: AddOnKind;
  name: string;
  description: string;
  unit: AddOnUnit;
  maxQuantity: number;
  priceCents: number;
}

export type SaleAudience = 'PUBLIC' | 'LOYALTY' | 'OFFER_CODE';

export interface SaleWindow {
  id: string;
  eventId: string;
  name: string;
  audience: SaleAudience;
  minLoyaltyTier: Exclude<LoyaltyTier, 'NONE'> | null;
  startsAt: Date;
  endsAt: Date | null;
}

export interface OfferCode {
  code: string;
  eventId: string;
  partnerName: string;
  saleWindowId: string;
  active: boolean;
}

export type InventoryKind = 'PASS' | 'ROOM_NIGHT' | 'ADD_ON';

export interface InventoryLevel {
  sku: string;
  eventId: string;
  kind: InventoryKind;
  refId: string;
  night: IsoDate | null;
  capacity: number;
  held: number;
  sold: number;
}

export const sku = {
  pass: (productId: string) => `PASS:${productId}`,
  roomNight: (roomTypeId: string, night: IsoDate) => `ROOM:${roomTypeId}:${night}`,
  addOn: (addOnId: string) => `ADDON:${addOnId}`,
};
