import {
  adult,
  catalog,
  product,
  resolved,
  roundTrip,
  rulePolicy,
  tierOf,
  withPassport,
} from '../../test/fixtures/packages.js';
import type { OfferCode, SaleWindow } from '../catalog/catalog.types.js';
import {
  checkPurchaseLimit,
  checkSaleAccess,
  checkTravellerEligibility,
} from './eligibility.rules.js';

const TODAY = '2027-06-01';
const codes = (violations: { code: string }[]) => violations.map((violation) => violation.code);

const club = product('club-3day');
const clubPackage = (dateOfBirth: string) =>
  resolved({
    passProduct: club,
    tier: tierOf(club.tier),
    travellers: [adult('Jamie', 'Lee', dateOfBirth)],
  });

describe('traveller eligibility', () => {
  describe('age', () => {
    // The club pass starts on Thursday 18 November 2027.
    it('admits a guest who turns 21 on the first pass day', () => {
      expect(checkTravellerEligibility(clubPackage('2006-11-18'), rulePolicy, TODAY)).toEqual([]);
    });

    it('rejects a guest under 21 for 21+ tiers', () => {
      const violations = checkTravellerEligibility(clubPackage('2006-11-19'), rulePolicy, TODAY);
      expect(violations).toEqual([
        expect.objectContaining({ code: 'AGE_RESTRICTED', field: 'travellers.0.dateOfBirth' }),
      ]);
      expect(violations[0]?.message).toContain('Jamie Lee will be 20');
    });

    it('allows minors in the grandstand only with an adult on the booking', () => {
      const teen = adult('Kai', 'Lee', '2012-05-05');
      const grandstand = product('ga-3day');
      const alone = resolved({
        passProduct: grandstand,
        tier: tierOf(grandstand.tier),
        travellers: [teen],
      });
      expect(codes(checkTravellerEligibility(alone, rulePolicy, TODAY))).toEqual([
        'MINOR_REQUIRES_ADULT',
      ]);

      const accompanied = resolved({
        passProduct: grandstand,
        tier: tierOf(grandstand.tier),
        travellers: [teen, adult()],
      });
      expect(checkTravellerEligibility(accompanied, rulePolicy, TODAY)).toEqual([]);
    });

    it('never lets an adult companion admit a minor to a 21+ tier', () => {
      const pkg = resolved({
        passProduct: club,
        tier: tierOf(club.tier),
        travellers: [adult(), adult('Kai', 'Lee', '2012-05-05')],
      });
      expect(codes(checkTravellerEligibility(pkg, rulePolicy, TODAY))).toEqual(['AGE_RESTRICTED']);
    });

    it('rejects dates of birth in the future', () => {
      expect(
        codes(checkTravellerEligibility(clubPackage('2030-01-01'), rulePolicy, TODAY)),
      ).toEqual(['DATE_OF_BIRTH_INVALID']);
    });
  });

  describe('travel documents', () => {
    const international = { ...roundTrip(), international: true };
    // The return flight lands 2027-11-21, so passports must be valid until 2028-05-21.

    it('does not ask for passports on domestic flights', () => {
      expect(
        checkTravellerEligibility(resolved({ flight: roundTrip() }), rulePolicy, TODAY),
      ).toEqual([]);
    });

    it('requires passport details for international flights', () => {
      const violations = checkTravellerEligibility(
        resolved({ flight: international }),
        rulePolicy,
        TODAY,
      );
      expect(violations).toEqual([
        expect.objectContaining({
          code: 'TRAVEL_DOCUMENT_REQUIRED',
          field: 'travellers.0.document',
        }),
        expect.objectContaining({
          code: 'TRAVEL_DOCUMENT_REQUIRED',
          field: 'travellers.1.document',
        }),
      ]);
    });

    it('requires six months of validity after the return date', () => {
      const tooSoon = resolved({
        flight: international,
        travellers: [
          withPassport(adult(), '2028-05-20'),
          withPassport(adult('Sam', 'Rivera', '1990-07-01'), '2028-05-21'),
        ],
      });
      const violations = checkTravellerEligibility(tooSoon, rulePolicy, TODAY);
      expect(violations).toEqual([
        expect.objectContaining({
          code: 'TRAVEL_DOCUMENT_EXPIRES_TOO_SOON',
          field: 'travellers.0.document.expiresOn',
        }),
      ]);
      expect(violations[0]?.message).toContain('Sun, May 21, 2028');
    });
  });
});

describe('sale access', () => {
  const now = new Date('2027-06-01T12:00:00Z');
  const opensPublic = new Date('2027-07-01T16:00:00Z');
  const windows: SaleWindow[] = [
    {
      id: 'loyalty',
      eventId: catalog.event.id,
      name: 'Loyalty',
      audience: 'LOYALTY',
      minLoyaltyTier: 'GOLD',
      startsAt: new Date('2027-05-25T00:00:00Z'),
      endsAt: opensPublic,
    },
    {
      id: 'partner',
      eventId: catalog.event.id,
      name: 'Partner',
      audience: 'OFFER_CODE',
      minLoyaltyTier: null,
      startsAt: new Date('2027-05-31T00:00:00Z'),
      endsAt: opensPublic,
    },
    {
      id: 'public',
      eventId: catalog.event.id,
      name: 'General',
      audience: 'PUBLIC',
      minLoyaltyTier: null,
      startsAt: opensPublic,
      endsAt: null,
    },
  ];
  const partnerCode: OfferCode = {
    code: 'PARTNER',
    eventId: catalog.event.id,
    partnerName: 'Partner',
    saleWindowId: 'partner',
    active: true,
  };
  const input = (overrides: Partial<Parameters<typeof checkSaleAccess>[0]> = {}) => ({
    windows,
    loyaltyTier: 'NONE' as const,
    offerCodeEntered: null,
    offerCode: null,
    now,
    timeZone: 'America/Los_Angeles',
    ...overrides,
  });

  it('lets Gold and Platinum members into the loyalty pre-sale', () => {
    expect(checkSaleAccess(input({ loyaltyTier: 'GOLD' }))).toEqual([]);
    expect(checkSaleAccess(input({ loyaltyTier: 'PLATINUM' }))).toEqual([]);
  });

  it('lets a valid partner offer code into the partner pre-sale', () => {
    expect(checkSaleAccess(input({ offerCodeEntered: 'partner', offerCode: partnerCode }))).toEqual(
      [],
    );
  });

  it('explains who the current pre-sale is for and when general sale opens', () => {
    const violations = checkSaleAccess(input({ loyaltyTier: 'SILVER' }));
    expect(codes(violations)).toEqual(['PRESALE_ACCESS_REQUIRED']);
    expect(violations[0]?.message).toContain(
      'gold loyalty members and above and partner offer-code holders',
    );
    expect(violations[0]?.message).toContain('Thu, Jul 1');
  });

  it('rejects unknown or inactive offer codes', () => {
    expect(codes(checkSaleAccess(input({ offerCodeEntered: 'NOPE' })))).toEqual([
      'OFFER_CODE_INVALID',
      'PRESALE_ACCESS_REQUIRED',
    ]);
    expect(
      codes(
        checkSaleAccess(
          input({ offerCodeEntered: 'PARTNER', offerCode: { ...partnerCode, active: false } }),
        ),
      ),
    ).toEqual(['OFFER_CODE_INVALID', 'PRESALE_ACCESS_REQUIRED']);
  });

  it('opens to everyone at general sale', () => {
    expect(checkSaleAccess(input({ now: opensPublic }))).toEqual([]);
  });

  it('reports sales not yet open, and sales closed', () => {
    const early = checkSaleAccess(input({ now: new Date('2027-05-01T00:00:00Z') }));
    expect(codes(early)).toEqual(['SALE_NOT_OPEN']);
    const closed = checkSaleAccess(
      input({
        windows: windows
          .map((w) => ({ ...w, endsAt: new Date('2027-05-31T12:00:00Z') }))
          .slice(0, 2),
      }),
    );
    expect(closed).toEqual([
      expect.objectContaining({
        code: 'SALE_NOT_OPEN',
        message: 'Sales for this event are closed.',
      }),
    ]);
  });
});

describe('purchase limits', () => {
  const tier = tierOf('HOSPITALITY_CLUB');

  it('allows purchases up to the per-customer limit', () => {
    expect(checkPurchaseLimit(tier, 2, 2)).toEqual([]);
  });

  it('counts passes already held or booked', () => {
    const violations = checkPurchaseLimit(tier, 3, 2);
    expect(violations).toEqual([
      expect.objectContaining({ code: 'PURCHASE_LIMIT_EXCEEDED', field: 'passes.quantity' }),
    ]);
    expect(violations[0]?.message).toContain(
      'limited to 4 passes per customer. You already have 3, so you can add up to 1',
    );
  });
});
