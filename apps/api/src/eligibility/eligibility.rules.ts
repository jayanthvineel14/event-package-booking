import type { PackageRulePolicy } from '../config/app-config.js';
import {
  loyaltyRank,
  type LoyaltyTier,
  type OfferCode,
  type PassTier,
  type SaleWindow,
} from '../catalog/catalog.types.js';
import { addMonthsClamped, ageOn, toIsoDate, type IsoDate } from '../common/dates.js';
import type { Violation } from '../common/errors.js';
import { formatDay, formatInstant, plural } from '../common/format.js';
import type { ResolvedPackage } from '../packages/package.types.js';
import { travellerName } from '../packages/traveller.js';

const MAX_PLAUSIBLE_AGE = 120;

/** Age and travel-document rules for every traveller on the package. */
export function checkTravellerEligibility(
  pkg: Pick<ResolvedPackage, 'travellers' | 'tier' | 'passProduct' | 'flight'>,
  policy: Pick<PackageRulePolicy, 'adultAge' | 'travelDocumentValidityMonths'>,
  today: IsoDate,
): Violation[] {
  const violations: Violation[] = [];
  const firstPassDay = [...pkg.passProduct.validDays].sort()[0] ?? today;
  const ages: number[] = [];

  pkg.travellers.forEach((traveller, index) => {
    const name = travellerName(traveller);
    if (traveller.dateOfBirth > today || ageOn(traveller.dateOfBirth, today) > MAX_PLAUSIBLE_AGE) {
      violations.push({
        code: 'DATE_OF_BIRTH_INVALID',
        field: `travellers.${index}.dateOfBirth`,
        message: `Check the date of birth for ${name}.`,
      });
      return;
    }
    const age = ageOn(traveller.dateOfBirth, firstPassDay);
    ages.push(age);
    if (pkg.tier.minAge !== null && age < pkg.tier.minAge) {
      violations.push({
        code: 'AGE_RESTRICTED',
        field: `travellers.${index}.dateOfBirth`,
        message: `${pkg.tier.name} is for guests aged ${pkg.tier.minAge} and over. ${name} will be ${age} on ${formatDay(firstPassDay)}.`,
      });
    }
  });

  if (pkg.tier.minorsRequireAdult) {
    const hasMinor = ages.some((age) => age < policy.adultAge);
    const hasAdult = ages.some((age) => age >= policy.adultAge);
    if (hasMinor && !hasAdult) {
      violations.push({
        code: 'MINOR_REQUIRES_ADULT',
        field: 'travellers',
        message: `Guests under ${policy.adultAge} must be accompanied by an adult (${policy.adultAge}+) on the same booking.`,
      });
    }
  }

  if (pkg.flight?.international) {
    const returnDate = toIsoDate(new Date(pkg.flight.inbound.arriveAt));
    const validUntil = addMonthsClamped(returnDate, policy.travelDocumentValidityMonths);
    pkg.travellers.forEach((traveller, index) => {
      const name = travellerName(traveller);
      if (!traveller.document) {
        violations.push({
          code: 'TRAVEL_DOCUMENT_REQUIRED',
          field: `travellers.${index}.document`,
          message: `${name} needs passport details for an international flight.`,
        });
      } else if (traveller.document.expiresOn < validUntil) {
        violations.push({
          code: 'TRAVEL_DOCUMENT_EXPIRES_TOO_SOON',
          field: `travellers.${index}.document.expiresOn`,
          message: `${name}'s passport expires ${formatDay(traveller.document.expiresOn)}. It must be valid until at least ${formatDay(validUntil)}, ${plural(policy.travelDocumentValidityMonths, 'month')} after your return.`,
        });
      }
    });
  }
  return violations;
}

export interface SaleAccessInput {
  windows: SaleWindow[];
  loyaltyTier: LoyaltyTier;
  /** The code the customer typed, if any. */
  offerCodeEntered: string | null;
  /** The matching offer code record, if one exists for this event. */
  offerCode: OfferCode | null;
  now: Date;
  timeZone: string;
}

function isOpen(window: SaleWindow, now: Date): boolean {
  return window.startsAt <= now && (window.endsAt === null || now < window.endsAt);
}

function qualifies(
  window: SaleWindow,
  input: SaleAccessInput,
  validCode: OfferCode | null,
): boolean {
  switch (window.audience) {
    case 'PUBLIC':
      return true;
    case 'LOYALTY':
      return (
        window.minLoyaltyTier !== null &&
        loyaltyRank(input.loyaltyTier) >= loyaltyRank(window.minLoyaltyTier)
      );
    case 'OFFER_CODE':
      return validCode !== null && validCode.saleWindowId === window.id;
  }
}

/** Pre-sale and on-sale windows: loyalty tiers and partner offer codes unlock early access. */
export function checkSaleAccess(input: SaleAccessInput): Violation[] {
  const violations: Violation[] = [];
  const validCode =
    input.offerCode &&
    input.offerCode.active &&
    input.windows.some((w) => w.id === input.offerCode?.saleWindowId)
      ? input.offerCode
      : null;
  if (input.offerCodeEntered && !validCode) {
    violations.push({
      code: 'OFFER_CODE_INVALID',
      field: 'offerCode',
      message: `The offer code "${input.offerCodeEntered}" is not valid for this event.`,
    });
  }

  const open = input.windows.filter((window) => isOpen(window, input.now));
  if (open.some((window) => qualifies(window, input, validCode))) {
    return violations;
  }

  const nextOwnWindow = input.windows
    .filter((window) => window.startsAt > input.now && qualifies(window, input, validCode))
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())[0];
  const opensText = nextOwnWindow
    ? ` Sales open to you ${formatInstant(nextOwnWindow.startsAt, input.timeZone)}.`
    : '';

  if (open.length > 0) {
    const audiences = open.map((window) =>
      window.audience === 'LOYALTY'
        ? `${(window.minLoyaltyTier ?? '').toLowerCase()} loyalty members and above`
        : window.audience === 'OFFER_CODE'
          ? 'partner offer-code holders'
          : 'everyone',
    );
    violations.push({
      code: 'PRESALE_ACCESS_REQUIRED',
      field: 'offerCode',
      message: `The current pre-sale is open to ${audiences.join(' and ')}.${opensText}`,
    });
  } else {
    violations.push({
      code: 'SALE_NOT_OPEN',
      message: nextOwnWindow
        ? `Sales are not open yet.${opensText}`
        : 'Sales for this event are closed.',
    });
  }
  return violations;
}

/** Anti-scalping limit: passes per customer per tier across open holds and bookings. */
export function checkPurchaseLimit(
  tier: PassTier,
  alreadyCommitted: number,
  requested: number,
): Violation[] {
  if (alreadyCommitted + requested <= tier.perCustomerLimit) {
    return [];
  }
  const remaining = Math.max(0, tier.perCustomerLimit - alreadyCommitted);
  return [
    {
      code: 'PURCHASE_LIMIT_EXCEEDED',
      field: 'passes.quantity',
      message: `${tier.name} is limited to ${plural(tier.perCustomerLimit, 'pass', 'passes')} per customer. You already have ${alreadyCommitted}, so you can add ${remaining === 0 ? 'no more' : `up to ${remaining}`}.`,
    },
  ];
}
