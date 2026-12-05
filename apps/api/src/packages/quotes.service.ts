import { Injectable } from '@nestjs/common';
import { CatalogRepository } from '../catalog/catalog.repository.js';
import type { Violation } from '../common/errors.js';
import type { Customer } from '../customers/customers.repository.js';
import { EligibilityService } from '../eligibility/eligibility.service.js';
import type { PriceBreakdown } from '../pricing/pricing.js';
import { packageLines, PackageEvaluator } from './package-evaluator.js';
import type { PackageRequest, ResolvedPackage } from './package.types.js';

export interface QuoteView {
  valid: boolean;
  violations: Violation[];
  price: PriceBreakdown | null;
}

const UNPRICEABLE: ReadonlySet<string> = new Set([
  'HOTEL_DATES_INVALID',
  'HOTEL_DATES_UNAVAILABLE',
]);

/**
 * A dry run of hold creation: every rule, eligibility check and availability check, plus a price,
 * without reserving anything. Lets the builder show all problems before the customer commits.
 */
@Injectable()
export class QuotesService {
  constructor(
    private readonly evaluator: PackageEvaluator,
    private readonly eligibility: EligibilityService,
    private readonly catalog: CatalogRepository,
  ) {}

  async quote(customer: Customer, request: PackageRequest): Promise<QuoteView> {
    const { pkg, violations } = await this.evaluator.resolve(request);
    if (!pkg) {
      return { valid: false, violations, price: null };
    }
    const all: Violation[] = [
      ...this.evaluator.checkRules(pkg),
      ...(await this.eligibility.saleAccess(pkg, customer.loyaltyTier)),
      ...(await this.eligibility.purchaseLimit(customer.id, pkg)),
      ...(await this.eligibility.duplicateBookings(pkg)),
      ...(await this.availability(pkg)),
    ];
    const price = all.some((violation) => UNPRICEABLE.has(violation.code))
      ? null
      : this.evaluator.price(pkg);
    return { valid: all.length === 0, violations: all, price };
  }

  private async availability(pkg: ResolvedPackage): Promise<Violation[]> {
    const lines = packageLines(pkg);
    const levels = new Map(
      (await this.catalog.inventory(lines.map((line) => line.sku))).map((l) => [l.sku, l]),
    );
    return lines.flatMap((line) => {
      const level = levels.get(line.sku);
      const left = level ? level.capacity - level.held - level.sold : 0;
      if (left >= line.quantity) {
        return [];
      }
      const what =
        line.kind === 'PASS'
          ? pkg.passProduct.name
          : line.kind === 'ROOM_NIGHT'
            ? `${pkg.hotel?.roomType.name ?? 'Room'} on ${level?.night ?? 'one night'}`
            : (pkg.addOns.find(({ addOn }) => addOn.id === line.refId)?.addOn.name ?? 'An add-on');
      return [
        {
          code: 'INSUFFICIENT_INVENTORY' as const,
          field:
            line.kind === 'PASS'
              ? 'passes.quantity'
              : line.kind === 'ROOM_NIGHT'
                ? 'hotel'
                : 'addOns',
          message: `${what}: ${Math.max(0, left)} left, ${line.quantity} requested.`,
        },
      ];
    });
  }
}
