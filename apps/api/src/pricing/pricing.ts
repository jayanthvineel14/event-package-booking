import type { PricingPolicy } from '../config/app-config.js';
import { nightsOfStay, type IsoDate } from '../common/dates.js';
import { plural } from '../common/format.js';
import {
  applyBasisPoints,
  formatBasisPoints,
  multiplyCents,
  sumCents,
  type Cents,
} from '../common/money.js';

export type PriceLineCode =
  'PASS' | 'ROOM' | 'FLIGHT' | 'ADD_ON' | 'BUNDLE_DISCOUNT' | 'RESORT_FEE' | 'ROOM_TAX';

export interface PriceLine {
  code: PriceLineCode;
  label: string;
  quantity: number;
  unitCents: Cents | null;
  amountCents: Cents;
  /** Supporting detail, e.g. the nightly rates behind a room line. */
  detail?: string;
}

export interface PriceBreakdown {
  currency: string;
  items: PriceLine[];
  discounts: PriceLine[];
  fees: PriceLine[];
  taxes: PriceLine[];
  subtotalCents: Cents;
  discountCents: Cents;
  feesCents: Cents;
  taxesCents: Cents;
  totalCents: Cents;
}

export interface PricingInput {
  currency: string;
  pass: { name: string; unitCents: Cents; quantity: number };
  hotel: {
    name: string;
    rooms: number;
    checkIn: IsoDate;
    checkOut: IsoDate;
    nightlyRates: { night: IsoDate; rateCents: Cents }[];
  } | null;
  flight: {
    label: string;
    passengers: number;
    /** Supplier fare per passenger per leg, or the supplier's held total when known. */
    outboundFareCents: Cents;
    returnFareCents: Cents;
    heldTotalCents?: Cents;
  } | null;
  addOns: { name: string; unitCents: Cents; quantity: number }[];
}

/**
 * Prices a package in integer cents.
 *
 * - Bundle discount applies to passes only (supplier fares and hotel rates are net), rounded down.
 * - The resort fee is charged per room per night.
 * - Room tax is a configured rate applied to room charges plus resort fees, rounded half up.
 */
export function pricePackage(input: PricingInput, policy: PricingPolicy): PriceBreakdown {
  const items: PriceLine[] = [];
  const discounts: PriceLine[] = [];
  const fees: PriceLine[] = [];
  const taxes: PriceLine[] = [];

  const passAmount = multiplyCents(input.pass.unitCents, input.pass.quantity);
  items.push({
    code: 'PASS',
    label: input.pass.name,
    quantity: input.pass.quantity,
    unitCents: input.pass.unitCents,
    amountCents: passAmount,
  });

  if (input.hotel) {
    const nights = nightsOfStay(input.hotel.checkIn, input.hotel.checkOut);
    if (nights.length !== input.hotel.nightlyRates.length) {
      throw new RangeError('A nightly rate is required for every night of the stay');
    }
    const perRoom = sumCents(input.hotel.nightlyRates.map((rate) => rate.rateCents));
    const roomAmount = multiplyCents(perRoom, input.hotel.rooms);
    items.push({
      code: 'ROOM',
      label: `${input.hotel.name}, ${plural(input.hotel.rooms, 'room')} x ${plural(nights.length, 'night')}`,
      quantity: input.hotel.rooms,
      unitCents: perRoom,
      amountCents: roomAmount,
      detail: input.hotel.nightlyRates.map((rate) => `${rate.night}: ${rate.rateCents}`).join(', '),
    });

    const roomNights = input.hotel.rooms * nights.length;
    const resortFee = multiplyCents(policy.resortFeeCentsPerRoomNight, roomNights);
    if (resortFee > 0) {
      fees.push({
        code: 'RESORT_FEE',
        label: `Resort fee, ${plural(roomNights, 'room night')}`,
        quantity: roomNights,
        unitCents: policy.resortFeeCentsPerRoomNight,
        amountCents: resortFee,
      });
    }

    const roomTax = applyBasisPoints(roomAmount + resortFee, policy.roomTaxBps, 'half-up');
    if (roomTax > 0) {
      taxes.push({
        code: 'ROOM_TAX',
        label: `Room tax (${formatBasisPoints(policy.roomTaxBps)} of room and resort fee)`,
        quantity: 1,
        unitCents: null,
        amountCents: roomTax,
      });
    }
  }

  if (input.flight) {
    const perPassenger = input.flight.outboundFareCents + input.flight.returnFareCents;
    const computed = multiplyCents(perPassenger, input.flight.passengers);
    // A supplier hold fixes the fare; if it differs from the searched fare, the held total wins.
    const amount = input.flight.heldTotalCents ?? computed;
    items.push({
      code: 'FLIGHT',
      label: input.flight.label,
      quantity: input.flight.passengers,
      unitCents: amount === computed ? perPassenger : null,
      amountCents: amount,
    });
  }

  for (const addOn of input.addOns) {
    items.push({
      code: 'ADD_ON',
      label: addOn.name,
      quantity: addOn.quantity,
      unitCents: addOn.unitCents,
      amountCents: multiplyCents(addOn.unitCents, addOn.quantity),
    });
  }

  const bundleBps = input.hotel
    ? input.flight
      ? policy.bundlePassHotelFlightBps
      : policy.bundlePassHotelBps
    : 0;
  const discount = applyBasisPoints(passAmount, bundleBps, 'down');
  if (discount > 0) {
    discounts.push({
      code: 'BUNDLE_DISCOUNT',
      label: `Bundle saving on passes (${formatBasisPoints(bundleBps)}, ${input.flight ? 'pass + hotel + flight' : 'pass + hotel'})`,
      quantity: 1,
      unitCents: null,
      amountCents: -discount,
    });
  }

  const subtotalCents = sumCents(items.map((line) => line.amountCents));
  const discountCents = sumCents(discounts.map((line) => -line.amountCents));
  const feesCents = sumCents(fees.map((line) => line.amountCents));
  const taxesCents = sumCents(taxes.map((line) => line.amountCents));
  return {
    currency: input.currency,
    items,
    discounts,
    fees,
    taxes,
    subtotalCents,
    discountCents,
    feesCents,
    taxesCents,
    totalCents: subtotalCents - discountCents + feesCents + taxesCents,
  };
}
