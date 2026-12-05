import {
  addOn,
  adult,
  hotel,
  product,
  resolved,
  roundTrip,
  rulePolicy,
  tierOf,
} from '../../test/fixtures/packages.js';
import { bookedSessions, checkPackageRules } from './package-rules.js';

const codes = (violations: { code: string }[]) => violations.map((violation) => violation.code);

describe('package rules', () => {
  it('accepts a coherent pass, hotel, flight and add-on package', () => {
    const pkg = resolved({
      hotel: hotel('2027-11-17', '2027-11-21'),
      flight: roundTrip(),
      addOns: [
        { addOn: addOn('spa'), quantity: 2 },
        { addOn: addOn('dining-credit'), quantity: 1 },
      ],
    });
    expect(checkPackageRules(pkg, rulePolicy)).toEqual([]);
  });

  it('only counts sessions on the days the pass is valid', () => {
    expect(bookedSessions(resolved()).map((session) => session.name)).toEqual([
      'Practice 1',
      'Practice 2',
      'Practice 3',
      'Qualifying',
      'Race',
    ]);
    const raceNight = product('ga-race');
    expect(
      bookedSessions(resolved({ passProduct: raceNight, tier: tierOf(raceNight.tier) })).map(
        (s) => s.name,
      ),
    ).toEqual(['Race']);
  });

  describe('party size', () => {
    it('requires one pass per traveller', () => {
      const violations = checkPackageRules(resolved({ passQuantity: 3 }), rulePolicy);
      expect(violations).toEqual([
        expect.objectContaining({ code: 'PARTY_SIZE_MISMATCH', field: 'passes.quantity' }),
      ]);
      expect(violations[0]?.message).toContain('3 passes for 2 travellers');
    });

    it('rejects the same person twice, ignoring case and accents', () => {
      const violations = checkPackageRules(
        resolved({
          travellers: [adult('José', 'Núñez', '1980-01-01'), adult('jose', 'NUNEZ', '1980-01-01')],
        }),
        rulePolicy,
      );
      expect(violations).toEqual([
        expect.objectContaining({ code: 'DUPLICATE_TRAVELLER', field: 'travellers.1' }),
      ]);
    });
  });

  describe('hotel', () => {
    it('rejects check-out on or before check-in', () => {
      expect(
        codes(
          checkPackageRules(resolved({ hotel: hotel('2027-11-20', '2027-11-20') }), rulePolicy),
        ),
      ).toEqual(['HOTEL_DATES_INVALID']);
    });

    it('requires the stay to include race night', () => {
      const raceNight = product('ga-race');
      const pkg = resolved({
        passProduct: { ...raceNight, validDays: ['2027-11-19'] },
        tier: tierOf(raceNight.tier),
        hotel: hotel('2027-11-18', '2027-11-20'),
      });
      expect(codes(checkPackageRules(pkg, rulePolicy))).toEqual(['HOTEL_MUST_COVER_RACE_NIGHT']);
    });

    it('requires every pass day to be a night of the stay', () => {
      const violations = checkPackageRules(
        resolved({ hotel: hotel('2027-11-19', '2027-11-22') }),
        rulePolicy,
      );
      expect(violations).toEqual([expect.objectContaining({ code: 'PASS_DAYS_OUTSIDE_STAY' })]);
      expect(violations[0]?.message).toContain('Thu, Nov 18, 2027');
    });

    it('treats check-out day as outside the stay because sessions run at night', () => {
      const raceNight = product('ga-race');
      const pkg = resolved({
        passProduct: raceNight,
        tier: tierOf(raceNight.tier),
        hotel: hotel('2027-11-19', '2027-11-20'),
      });
      expect(codes(checkPackageRules(pkg, rulePolicy))).toEqual([
        'HOTEL_MUST_COVER_RACE_NIGHT',
        'PASS_DAYS_OUTSIDE_STAY',
      ]);
    });

    it('reports nights the resort is not selling', () => {
      const stay = hotel('2027-11-17', '2027-11-21');
      const pkg = resolved({ hotel: { ...stay, nights: stay.nights.slice(1) } });
      expect(codes(checkPackageRules(pkg, rulePolicy))).toEqual(['HOTEL_DATES_UNAVAILABLE']);
    });

    it('checks room occupancy against the party size', () => {
      const party = [adult('A', 'One'), adult('B', 'Two'), adult('C', 'Three')];
      expect(
        codes(
          checkPackageRules(
            resolved({
              travellers: party,
              hotel: hotel('2027-11-17', '2027-11-21', 1, 'deluxe-king'),
            }),
            rulePolicy,
          ),
        ),
      ).toEqual(['ROOM_OCCUPANCY_EXCEEDED']);
      expect(
        codes(
          checkPackageRules(
            resolved({
              travellers: party,
              hotel: hotel('2027-11-17', '2027-11-21', 2, 'deluxe-king'),
            }),
            rulePolicy,
          ),
        ),
      ).toEqual([]);
    });

    it('rejects more rooms than travellers', () => {
      const pkg = resolved({ travellers: [adult()], hotel: hotel('2027-11-17', '2027-11-21', 2) });
      expect(codes(checkPackageRules(pkg, rulePolicy))).toEqual(['ROOM_COUNT_EXCEEDS_PARTY']);
    });
  });

  describe('flights', () => {
    // Practice 1 starts 2027-11-19T02:30Z; with a 120-minute buffer the latest arrival is 00:30Z.
    it('requires arrival before the first booked session, honouring the buffer', () => {
      const onTime = roundTrip({
        outbound: { arriveAt: '2027-11-19T00:30:00.000Z', departAt: '2027-11-18T23:20:00.000Z' },
      });
      expect(checkPackageRules(resolved({ flight: onTime }), rulePolicy)).toEqual([]);

      const late = roundTrip({
        outbound: { arriveAt: '2027-11-19T00:31:00.000Z', departAt: '2027-11-18T23:21:00.000Z' },
      });
      expect(checkPackageRules(resolved({ flight: late }), rulePolicy)).toEqual([
        expect.objectContaining({
          code: 'FLIGHT_ARRIVES_TOO_LATE',
          field: 'flight.outboundFlightId',
        }),
      ]);
    });

    it('allows a race-night pass holder to fly in on race day', () => {
      const raceNight = product('ga-race');
      const flight = roundTrip({
        outbound: { departAt: '2027-11-20T15:00:00.000Z', arriveAt: '2027-11-20T16:10:00.000Z' },
      });
      expect(
        checkPackageRules(
          resolved({ passProduct: raceNight, tier: tierOf(raceNight.tier), flight }),
          rulePolicy,
        ),
      ).toEqual([]);
    });

    it('requires the return flight to leave after the last session ends', () => {
      // The race ends 2027-11-21T08:00Z; a 23:30 Saturday departure (07:30Z) is too early.
      const early = roundTrip({
        inbound: { departAt: '2027-11-21T07:30:00.000Z', arriveAt: '2027-11-21T08:40:00.000Z' },
      });
      expect(codes(checkPackageRules(resolved({ flight: early }), rulePolicy))).toEqual([
        'FLIGHT_DEPARTS_TOO_EARLY',
      ]);
      const justAfter = roundTrip({
        inbound: { departAt: '2027-11-21T09:00:00.000Z', arriveAt: '2027-11-21T10:10:00.000Z' },
      });
      expect(checkPackageRules(resolved({ flight: justAfter }), rulePolicy)).toEqual([]);
    });

    it('requires a round trip through the event airport', () => {
      const wrong = roundTrip({ outbound: { destination: 'LAX' } });
      expect(codes(checkPackageRules(resolved({ flight: wrong }), rulePolicy))).toEqual([
        'FLIGHT_ROUTE_INVALID',
      ]);
    });

    it('needs a seat for every traveller in the chosen cabin', () => {
      const flight = { ...roundTrip(), fareClass: 'J' as const };
      const party = [
        adult('A', 'One'),
        adult('B', 'Two'),
        adult('C', 'Three'),
        adult('D', 'Four'),
        adult('E', 'Five'),
      ];
      expect(codes(checkPackageRules(resolved({ travellers: party, flight }), rulePolicy))).toEqual(
        ['FLIGHT_SEATS_UNAVAILABLE', 'FLIGHT_SEATS_UNAVAILABLE'],
      );
    });
  });

  describe('add-ons', () => {
    it('limits per-person add-ons to the party size', () => {
      const violations = checkPackageRules(
        resolved({ addOns: [{ addOn: addOn('spa'), quantity: 3 }] }),
        rulePolicy,
      );
      expect(violations).toEqual([
        expect.objectContaining({ code: 'ADDON_QUANTITY_INVALID', field: 'addOns.0.quantity' }),
      ]);
    });

    it('limits per-booking add-ons to their maximum', () => {
      expect(
        codes(
          checkPackageRules(
            resolved({ addOns: [{ addOn: addOn('dining-credit'), quantity: 4 }] }),
            rulePolicy,
          ),
        ),
      ).toEqual(['ADDON_QUANTITY_INVALID']);
    });

    it('rejects the same add-on listed twice', () => {
      const transfer = addOn('transfer');
      expect(
        codes(
          checkPackageRules(
            resolved({
              addOns: [
                { addOn: transfer, quantity: 1 },
                { addOn: transfer, quantity: 1 },
              ],
            }),
            rulePolicy,
          ),
        ),
      ).toEqual(['ADDON_DUPLICATED']);
    });
  });

  it('reports every problem at once', () => {
    const pkg = resolved({
      passQuantity: 1,
      hotel: hotel('2027-11-19', '2027-11-20', 3),
      addOns: [{ addOn: addOn('spa'), quantity: 5 }],
    });
    expect(codes(checkPackageRules(pkg, rulePolicy))).toEqual([
      'PARTY_SIZE_MISMATCH',
      'HOTEL_MUST_COVER_RACE_NIGHT',
      'PASS_DAYS_OUTSIDE_STAY',
      'ROOM_COUNT_EXCEEDS_PARTY',
      'ADDON_QUANTITY_INVALID',
    ]);
  });
});
