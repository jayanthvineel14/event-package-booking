import type { PricingPolicy } from '../config/app-config.js';
import { pricePackage, type PricingInput } from './pricing.js';

const policy: PricingPolicy = {
  resortFeeCentsPerRoomNight: 4_500,
  roomTaxBps: 1_200,
  bundlePassHotelBps: 500,
  bundlePassHotelFlightBps: 800,
};

const passOnly: PricingInput = {
  currency: 'USD',
  pass: { name: 'Premium Grandstand, 3-day', unitCents: 129_900, quantity: 2 },
  hotel: null,
  flight: null,
  addOns: [],
};

const stay: NonNullable<PricingInput['hotel']> = {
  name: 'Two Queen',
  rooms: 1,
  checkIn: '2027-11-17',
  checkOut: '2027-11-21',
  nightlyRates: [
    { night: '2027-11-17', rateCents: 37_900 },
    { night: '2027-11-18', rateCents: 45_500 },
    { night: '2027-11-19', rateCents: 60_600 },
    { night: '2027-11-20', rateCents: 60_600 },
  ],
};

const roundTrip: NonNullable<PricingInput['flight']> = {
  label: 'Round trip YYZ-LAS-YYZ, Economy',
  passengers: 2,
  outboundFareCents: 34_900,
  returnFareCents: 34_900,
};

describe('pricePackage', () => {
  it('prices passes only, with no discount, fee or tax', () => {
    const price = pricePackage(passOnly, policy);
    expect(price.items).toEqual([
      expect.objectContaining({
        code: 'PASS',
        quantity: 2,
        unitCents: 129_900,
        amountCents: 259_800,
      }),
    ]);
    expect(price.discounts).toEqual([]);
    expect(price.fees).toEqual([]);
    expect(price.taxes).toEqual([]);
    expect(price.totalCents).toBe(259_800);
  });

  it('prices pass + hotel with bundle discount, resort fee and room tax', () => {
    const price = pricePackage({ ...passOnly, hotel: stay }, policy);
    expect(price.items[1]).toEqual(
      expect.objectContaining({ code: 'ROOM', unitCents: 204_600, amountCents: 204_600 }),
    );
    // 5% of passes (259,800) = 12,990
    expect(price.discounts).toEqual([
      expect.objectContaining({ code: 'BUNDLE_DISCOUNT', amountCents: -12_990 }),
    ]);
    // 4 room-nights x 4,500
    expect(price.fees).toEqual([
      expect.objectContaining({ code: 'RESORT_FEE', quantity: 4, amountCents: 18_000 }),
    ]);
    // 12% of (204,600 + 18,000)
    expect(price.taxes).toEqual([
      expect.objectContaining({ code: 'ROOM_TAX', amountCents: 26_712 }),
    ]);
    expect(price).toEqual(
      expect.objectContaining({
        subtotalCents: 464_400,
        discountCents: 12_990,
        feesCents: 18_000,
        taxesCents: 26_712,
        totalCents: 496_122,
      }),
    );
  });

  it('uses the larger bundle rate with a flight and never discounts the fare', () => {
    const price = pricePackage({ ...passOnly, hotel: stay, flight: roundTrip }, policy);
    expect(price.items.find((line) => line.code === 'FLIGHT')).toEqual(
      expect.objectContaining({ quantity: 2, unitCents: 69_800, amountCents: 139_600 }),
    );
    // 8% of passes only
    expect(price.discountCents).toBe(20_784);
    expect(price.totalCents).toBe(464_400 + 139_600 - 20_784 + 18_000 + 26_712);
  });

  it('gives no bundle discount for pass + flight without a hotel', () => {
    expect(pricePackage({ ...passOnly, flight: roundTrip }, policy).discountCents).toBe(0);
  });

  it('charges the supplier-held fare when it differs from the searched fare', () => {
    const price = pricePackage(
      { ...passOnly, flight: { ...roundTrip, heldTotalCents: 141_000 } },
      policy,
    );
    expect(price.items.find((line) => line.code === 'FLIGHT')).toEqual(
      expect.objectContaining({ unitCents: null, amountCents: 141_000 }),
    );
  });

  it('multiplies rooms, nights and fees for multi-room stays', () => {
    const price = pricePackage({ ...passOnly, hotel: { ...stay, rooms: 2 } }, policy);
    expect(price.items[1]?.amountCents).toBe(409_200);
    expect(price.fees[0]?.amountCents).toBe(36_000);
    // 12% of 445,200 = 53,424
    expect(price.taxesCents).toBe(53_424);
  });

  it('adds add-ons at unit price times quantity', () => {
    const price = pricePackage(
      { ...passOnly, addOns: [{ name: 'Spa treatment', unitCents: 22_500, quantity: 2 }] },
      policy,
    );
    expect(price.items[1]).toEqual(
      expect.objectContaining({ code: 'ADD_ON', amountCents: 45_000 }),
    );
    expect(price.totalCents).toBe(304_800);
  });

  it('keeps every amount an integer and the total consistent', () => {
    const price = pricePackage(
      {
        ...passOnly,
        pass: { name: 'Odd', unitCents: 33_333, quantity: 3 },
        hotel: {
          ...stay,
          nightlyRates: stay.nightlyRates.map((rate) => ({
            ...rate,
            rateCents: rate.rateCents + 7,
          })),
        },
        addOns: [{ name: 'Credit', unitCents: 1_999, quantity: 1 }],
      },
      { ...policy, roomTaxBps: 1_338 },
    );
    const lines = [...price.items, ...price.discounts, ...price.fees, ...price.taxes];
    expect(lines.every((line) => Number.isInteger(line.amountCents))).toBe(true);
    expect(price.totalCents).toBe(lines.reduce((sum, line) => sum + line.amountCents, 0));
  });

  it('refuses a stay without a rate for every night', () => {
    expect(() =>
      pricePackage(
        { ...passOnly, hotel: { ...stay, nightlyRates: stay.nightlyRates.slice(1) } },
        policy,
      ),
    ).toThrow(RangeError);
  });
});
