import { Injectable } from '@nestjs/common';
import { CatalogRepository } from '../catalog/catalog.repository.js';
import type { LoyaltyTier, PassTierCode } from '../catalog/catalog.types.js';
import { Clock } from '../common/clock.js';
import type { Violation } from '../common/errors.js';
import { Database, type Queryable } from '../database/database.js';
import type { ResolvedPackage } from '../packages/package.types.js';
import { travellerFingerprint, travellerName } from '../packages/traveller.js';
import { checkPurchaseLimit, checkSaleAccess } from './eligibility.rules.js';

/** Hold states that count against purchase limits: open carts and completed bookings. */
export const COMMITTED_HOLD_STATUSES = ['PENDING', 'ACTIVE', 'CHECKOUT', 'CONVERTED'] as const;

/** Eligibility checks that need the database. The rules themselves live in eligibility.rules.ts. */
@Injectable()
export class EligibilityService {
  constructor(
    private readonly db: Database,
    private readonly catalog: CatalogRepository,
    private readonly clock: Clock,
  ) {}

  async saleAccess(pkg: ResolvedPackage, loyaltyTier: LoyaltyTier): Promise<Violation[]> {
    const [windows, offerCode] = await Promise.all([
      this.catalog.saleWindows(pkg.event.id),
      pkg.offerCode ? this.catalog.findOfferCode(pkg.offerCode) : Promise.resolve(null),
    ]);
    return checkSaleAccess({
      windows,
      loyaltyTier,
      offerCodeEntered: pkg.offerCode,
      offerCode: offerCode && offerCode.eventId === pkg.event.id ? offerCode : null,
      now: this.clock.now(),
      timeZone: pkg.event.timeZone,
    });
  }

  /** Passes of a tier this customer already holds or has booked for the event. */
  async committedPasses(
    customerId: string,
    eventId: string,
    tier: PassTierCode,
    q: Queryable = this.db,
  ): Promise<number> {
    const { rows } = await q.query<{ quantity: number }>(
      `SELECT COALESCE(SUM(hi.quantity), 0)::int AS quantity
         FROM holds h
         JOIN hold_items hi ON hi.hold_id = h.id AND hi.kind = 'PASS'
         JOIN pass_products pp ON pp.id = hi.ref_id
        WHERE h.customer_id = $1 AND h.event_id = $2 AND pp.tier = $3
          AND h.status = ANY($4::text[])`,
      [customerId, eventId, tier, COMMITTED_HOLD_STATUSES],
    );
    return rows[0]?.quantity ?? 0;
  }

  async purchaseLimit(
    customerId: string,
    pkg: ResolvedPackage,
    q: Queryable = this.db,
  ): Promise<Violation[]> {
    const committed = await this.committedPasses(customerId, pkg.event.id, pkg.tier.code, q);
    return checkPurchaseLimit(pkg.tier, committed, pkg.passQuantity);
  }

  /**
   * Read-only duplicate check used by quotes. Holds enforce the same rule atomically through the
   * traveller_claims primary key.
   */
  async duplicateBookings(pkg: ResolvedPackage, q: Queryable = this.db): Promise<Violation[]> {
    const fingerprints = pkg.travellers.map(travellerFingerprint);
    const { rows } = await q.query<{ fingerprint: string }>(
      `SELECT fingerprint FROM traveller_claims WHERE event_id = $1 AND fingerprint = ANY($2::text[])`,
      [pkg.event.id, fingerprints],
    );
    const taken = new Set(rows.map((row) => row.fingerprint));
    return duplicateViolations(pkg, taken);
  }
}

export function duplicateViolations(pkg: ResolvedPackage, taken: ReadonlySet<string>): Violation[] {
  return pkg.travellers.flatMap((traveller, index) =>
    taken.has(travellerFingerprint(traveller))
      ? [
          {
            code: 'DUPLICATE_BOOKING' as const,
            field: `travellers.${index}`,
            message: `${travellerName(traveller)} already has a booking or an open hold for this event.`,
          },
        ]
      : [],
  );
}
