import { z } from 'zod';
import type {
  AddOn,
  EventSession,
  PassProduct,
  PassTier,
  RaceEvent,
  RoomNight,
  RoomType,
} from '../catalog/catalog.types.js';
import { isIsoDate, type IsoDate } from '../common/dates.js';
import { FARE_CLASSES, type FareClass, type FlightOffer } from '../suppliers/supplier.types.js';

export const isoDateSchema = z
  .string()
  .refine(isIsoDate, { message: 'Must be a calendar date in YYYY-MM-DD format' });

const name = z.string().trim().min(1, 'Required').max(80);

export const travellerSchema = z.object({
  firstName: name,
  lastName: name,
  dateOfBirth: isoDateSchema,
  document: z
    .object({
      type: z.literal('PASSPORT'),
      number: z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9]{5,20}$/, 'Passport numbers are 5 to 20 letters or digits')
        .transform((value) => value.toUpperCase()),
      issuingCountry: z
        .string()
        .regex(/^[A-Za-z]{2}$/, 'Use the two-letter country code')
        .transform((value) => value.toUpperCase()),
      expiresOn: isoDateSchema,
    })
    .optional(),
});

export const packageRequestSchema = z
  .object({
    eventId: z.string().min(1).max(64),
    offerCode: z.string().trim().min(1).max(40).optional(),
    passes: z.object({
      productId: z.string().min(1).max(64),
      quantity: z.number().int().min(1).max(10),
    }),
    hotel: z
      .object({
        roomTypeId: z.string().min(1).max(64),
        checkIn: isoDateSchema,
        checkOut: isoDateSchema,
        rooms: z.number().int().min(1).max(5),
      })
      .optional(),
    flight: z
      .object({
        outboundFlightId: z.string().min(1).max(64),
        returnFlightId: z.string().min(1).max(64),
        fareClass: z.enum(FARE_CLASSES),
      })
      .optional(),
    addOns: z
      .array(
        z.object({ addOnId: z.string().min(1).max(64), quantity: z.number().int().min(1).max(20) }),
      )
      .max(10)
      .default([]),
    travellers: z.array(travellerSchema).min(1).max(10),
  })
  .strict();

export type PackageRequest = z.output<typeof packageRequestSchema>;
export type TravellerInput = z.output<typeof travellerSchema>;

export interface ResolvedHotel {
  roomType: RoomType;
  checkIn: IsoDate;
  checkOut: IsoDate;
  rooms: number;
  /** Rate rows found for the requested nights (may be fewer than the stay if dates are unsold). */
  nights: RoomNight[];
}

export interface ResolvedFlight {
  outbound: FlightOffer;
  inbound: FlightOffer;
  fareClass: FareClass;
  international: boolean;
}

/** A package request joined with the catalog and supplier data the rules need. */
export interface ResolvedPackage {
  event: RaceEvent;
  sessions: EventSession[];
  tier: PassTier;
  passProduct: PassProduct;
  passQuantity: number;
  hotel: ResolvedHotel | null;
  flight: ResolvedFlight | null;
  addOns: { addOn: AddOn; quantity: number }[];
  travellers: TravellerInput[];
  offerCode: string | null;
}
