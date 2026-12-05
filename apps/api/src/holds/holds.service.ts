import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AppConfig } from '../config/app-config.js';
import { Clock } from '../common/clock.js';
import { addSeconds } from '../common/dates.js';
import { DomainError, packageRejected } from '../common/errors.js';
import { formatDay } from '../common/format.js';
import { CustomersRepository, type Customer } from '../customers/customers.repository.js';
import { Database, type Queryable } from '../database/database.js';
import { duplicateViolations, EligibilityService } from '../eligibility/eligibility.service.js';
import { InventoryRepository, SoldOutError } from '../inventory/inventory.repository.js';
import { OutboxRepository } from '../outbox/outbox.repository.js';
import {
  flightLabel,
  packageLines,
  PackageEvaluator,
  type PackageLine,
} from '../packages/package-evaluator.js';
import type { PackageRequest, ResolvedPackage } from '../packages/package.types.js';
import { travellerFingerprint } from '../packages/traveller.js';
import type { PriceBreakdown } from '../pricing/pricing.js';
import {
  FlightSupplier,
  SupplierRejectedError,
  SupplierUnavailableError,
} from '../suppliers/supplier.types.js';
import {
  HoldsRepository,
  type FlightSummary,
  type HoldItem,
  type HoldRecord,
  type HoldStatus,
  type HoldTraveller,
  type StoredFlight,
} from './holds.repository.js';

export interface HoldView {
  id: string;
  status: HoldStatus;
  eventId: string;
  expiresAt: string;
  /** Server time at response, so clients can run an accurate countdown despite clock skew. */
  serverTime: string;
  partySize: number;
  offerCode: string | null;
  items: HoldItem[];
  flight: (StoredFlight & { label: string }) | null;
  travellers: { firstName: string; lastName: string }[];
  price: PriceBreakdown;
}

const SWEEP_BATCH = 100;

function summary(offer: FlightSummary): FlightSummary {
  const { id, flightNumber, origin, destination, departAt, arriveAt } = offer;
  return { id, flightNumber, origin, destination, departAt, arriveAt };
}

/**
 * Cart holds. Creating a hold reserves every inventory line with conditional updates in one
 * short transaction, then (if the package has flights) takes a seat hold at the airline.
 * The cart expires at the configured TTL or when the airline hold expires, whichever is first.
 */
@Injectable()
export class HoldsService {
  private readonly logger = new Logger(HoldsService.name);

  constructor(
    private readonly db: Database,
    private readonly holds: HoldsRepository,
    private readonly inventory: InventoryRepository,
    private readonly outbox: OutboxRepository,
    private readonly customers: CustomersRepository,
    private readonly eligibility: EligibilityService,
    private readonly evaluator: PackageEvaluator,
    private readonly supplier: FlightSupplier,
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  async create(customer: Customer, request: PackageRequest): Promise<HoldView> {
    const { pkg, violations } = await this.evaluator.resolve(request);
    if (!pkg) {
      throw packageRejected(violations);
    }
    const ruleViolations = [
      ...this.evaluator.checkRules(pkg),
      ...(await this.eligibility.saleAccess(pkg, customer.loyaltyTier)),
    ];
    if (ruleViolations.length > 0) {
      throw packageRejected(ruleViolations);
    }

    const now = this.clock.now();
    const holdId = randomUUID();
    const lines = packageLines(pkg);
    const price = this.evaluator.price(pkg);

    await this.db.transaction(async (client) => {
      // Serialise this customer's hold requests so limit and duplicate checks see each other.
      await this.customers.lock(client, customer.id);
      const open = await this.holds.findOpenForCustomer(client, customer.id, pkg.event.id);
      if (open) {
        throw new DomainError(
          409,
          'ACTIVE_HOLD_EXISTS',
          'You already have a hold for this event. Complete or release it before starting another.',
          [],
          { holdId: open.id },
        );
      }
      const limit = await this.eligibility.purchaseLimit(customer.id, pkg, client);
      if (limit.length > 0) {
        throw packageRejected(limit);
      }

      await this.holds.insert(client, {
        id: holdId,
        customerId: customer.id,
        eventId: pkg.event.id,
        status: pkg.flight ? 'PENDING' : 'ACTIVE',
        partySize: pkg.travellers.length,
        offerCode: pkg.offerCode,
        package: storedPackage(request),
        price,
        totalCents: price.totalCents,
        currency: price.currency,
        flight: pkg.flight
          ? {
              outbound: summary(pkg.flight.outbound),
              inbound: summary(pkg.flight.inbound),
              fareClass: pkg.flight.fareClass,
              international: pkg.flight.international,
            }
          : null,
        flightHoldToken: null,
        flightHoldExpiresAt: null,
        expiresAt: addSeconds(now, this.config.holdTtlSeconds),
        createdAt: now,
      });
      await this.holds.insertItems(client, holdId, lines);
      await this.holds.insertTravellers(client, holdId, storedTravellers(pkg));

      const conflicts = await this.holds.claimTravellers(
        client,
        pkg.event.id,
        holdId,
        pkg.travellers.map(travellerFingerprint),
      );
      if (conflicts.length > 0) {
        throw packageRejected(duplicateViolations(pkg, new Set(conflicts)));
      }

      try {
        await this.inventory.reserve(client, lines, now);
      } catch (error) {
        if (error instanceof SoldOutError) {
          throw new DomainError(409, 'SOLD_OUT', soldOutMessage(pkg, lines, error.sku), [], {
            sku: error.sku,
          });
        }
        throw error;
      }
    });

    if (pkg.flight) {
      await this.attachFlightHold(holdId, pkg);
    }
    return this.view(customer.id, holdId);
  }

  async get(customerId: string, holdId: string): Promise<HoldView> {
    return this.view(customerId, holdId);
  }

  /** Customer-initiated release of an open (not yet checking out) hold. */
  async release(customerId: string, holdId: string): Promise<HoldView> {
    const hold = await this.holds.find(this.db, holdId);
    if (!hold || hold.customerId !== customerId) {
      throw new DomainError(404, 'HOLD_NOT_FOUND', 'Hold not found.');
    }
    const closed = await this.db.transaction((client) =>
      this.close(client, holdId, ['PENDING', 'ACTIVE'], 'RELEASED', 'CUSTOMER_RELEASED'),
    );
    if (!closed) {
      throw new DomainError(
        409,
        'CHECKOUT_IN_PROGRESS',
        `This hold can no longer be released (${hold.status}).`,
      );
    }
    await this.cancelSupplierHold(closed);
    return this.view(customerId, holdId);
  }

  /** Expires open holds past their expiry and returns their stock. Safe to run on every replica. */
  async expireDue(): Promise<number> {
    const now = this.clock.now();
    const expired = await this.db.transaction(async (client) => {
      const due = await this.holds.lockExpired(client, now, SWEEP_BATCH);
      const closed: HoldRecord[] = [];
      for (const hold of due) {
        const record = await this.close(
          client,
          hold.id,
          ['PENDING', 'ACTIVE'],
          'EXPIRED',
          'TTL_ELAPSED',
        );
        if (record) {
          closed.push(record);
        }
      }
      return closed;
    });
    for (const hold of expired) {
      await this.cancelSupplierHold(hold);
    }
    if (expired.length > 0) {
      this.logger.log(`Expired ${expired.length} hold(s)`);
    }
    return expired.length;
  }

  /**
   * Closes a hold that still has stock in `held`: status change, stock release, traveller claims
   * and an outbox event, all in the caller's transaction. Returns null if the status did not match.
   */
  async close(
    client: Queryable,
    holdId: string,
    from: readonly HoldStatus[],
    to: 'RELEASED' | 'EXPIRED' | 'FAILED',
    reason: string,
  ): Promise<HoldRecord | null> {
    const now = this.clock.now();
    const hold = await this.holds.transition(client, holdId, from, to, now, reason);
    if (!hold) {
      return null;
    }
    const items = await this.holds.items(client, holdId);
    await this.inventory.releaseHeld(client, items, now);
    await this.holds.releaseClaims(client, holdId);
    if (to !== 'FAILED') {
      await this.outbox.enqueue(
        client,
        [
          {
            topic: to === 'EXPIRED' ? 'hold.expired' : 'hold.released',
            aggregateId: holdId,
            payload: {
              holdId,
              customerId: hold.customerId,
              eventId: hold.eventId,
              reason,
              items: items.map(({ sku, kind, quantity }) => ({ sku, kind, quantity })),
            },
          },
        ],
        now,
      );
    }
    return hold;
  }

  private async attachFlightHold(holdId: string, pkg: ResolvedPackage): Promise<void> {
    const flight = pkg.flight;
    if (!flight) {
      return;
    }
    let supplierHold;
    try {
      supplierHold = await this.supplier.createHold(
        {
          reference: holdId,
          segments: [
            { flightId: flight.outbound.id, fareClass: flight.fareClass },
            { flightId: flight.inbound.id, fareClass: flight.fareClass },
          ],
          passengers: pkg.travellers.map((traveller) => ({
            firstName: traveller.firstName,
            lastName: traveller.lastName,
            dateOfBirth: traveller.dateOfBirth,
            ...(traveller.document
              ? {
                  document: {
                    number: traveller.document.number,
                    issuingCountry: traveller.document.issuingCountry,
                    expiresOn: traveller.document.expiresOn,
                  },
                }
              : {}),
          })),
        },
        `${holdId}:flight-hold`,
      );
    } catch (error) {
      await this.db.transaction((client) =>
        this.close(client, holdId, ['PENDING'], 'FAILED', 'FLIGHT_HOLD_FAILED'),
      );
      if (error instanceof SupplierRejectedError) {
        throw new DomainError(
          409,
          'FLIGHT_UNAVAILABLE',
          `The airline could not hold these seats (${error.message}). Choose different flights.`,
        );
      }
      if (error instanceof SupplierUnavailableError) {
        throw new DomainError(
          502,
          'SUPPLIER_UNAVAILABLE',
          'The airline is not responding. Nothing was reserved; please try again.',
        );
      }
      throw error;
    }

    const supplierExpiry = new Date(supplierHold.expiresAt);
    const ttlExpiry = addSeconds(this.clock.now(), this.config.holdTtlSeconds);
    const price = this.evaluator.price(pkg, supplierHold.totalCents);
    const activated = await this.holds.activate(
      this.db,
      holdId,
      {
        flightHoldToken: supplierHold.token,
        flightHoldExpiresAt: supplierExpiry,
        expiresAt: supplierExpiry < ttlExpiry ? supplierExpiry : ttlExpiry,
        price,
        totalCents: price.totalCents,
      },
      this.clock.now(),
    );
    if (!activated) {
      await this.supplier
        .cancel(supplierHold.token, `${holdId}:flight-cancel`)
        .catch(() => undefined);
      throw new DomainError(
        409,
        'HOLD_EXPIRED',
        'Your hold expired before the airline responded. Please try again.',
      );
    }
  }

  private async cancelSupplierHold(hold: HoldRecord): Promise<void> {
    if (!hold.flightHoldToken) {
      return;
    }
    try {
      await this.supplier.cancel(hold.flightHoldToken, `${hold.id}:flight-cancel`);
    } catch (error) {
      // The airline hold expires on its own; releasing early only frees seats sooner.
      this.logger.warn(
        `Could not release airline hold for ${hold.id}: ${(error as Error).message}`,
      );
    }
  }

  private async view(customerId: string, holdId: string): Promise<HoldView> {
    const hold = await this.holds.find(this.db, holdId);
    if (!hold || hold.customerId !== customerId) {
      throw new DomainError(404, 'HOLD_NOT_FOUND', 'Hold not found.');
    }
    const [items, travellers] = await Promise.all([
      this.holds.items(this.db, holdId),
      this.holds.travellers(this.db, holdId),
    ]);
    return {
      id: hold.id,
      status: hold.status,
      eventId: hold.eventId,
      expiresAt: hold.expiresAt.toISOString(),
      serverTime: this.clock.now().toISOString(),
      partySize: hold.partySize,
      offerCode: hold.offerCode,
      items,
      flight: hold.flight ? { ...hold.flight, label: flightLabel(hold.flight) } : null,
      travellers: travellers.map(({ firstName, lastName }) => ({ firstName, lastName })),
      price: hold.price,
    };
  }
}

/** The request as stored on the hold, without traveller details (kept in hold_travellers). */
function storedPackage(request: PackageRequest): Record<string, unknown> {
  const { travellers: _travellers, ...rest } = request;
  return rest;
}

/** Travellers as stored: passport numbers are reduced to the last four characters. */
function storedTravellers(pkg: ResolvedPackage): HoldTraveller[] {
  return pkg.travellers.map((traveller, position) => ({
    position,
    firstName: traveller.firstName,
    lastName: traveller.lastName,
    dateOfBirth: traveller.dateOfBirth,
    documentType: traveller.document?.type ?? null,
    documentCountry: traveller.document?.issuingCountry ?? null,
    documentLast4: traveller.document ? traveller.document.number.slice(-4) : null,
    documentExpiresOn: traveller.document?.expiresOn ?? null,
    fingerprint: travellerFingerprint(traveller),
  }));
}

function soldOutMessage(pkg: ResolvedPackage, lines: PackageLine[], soldOutSku: string): string {
  const line = lines.find((candidate) => candidate.sku === soldOutSku);
  if (line?.kind === 'PASS') {
    return `${pkg.passProduct.name} does not have ${line.quantity} passes left.`;
  }
  if (line?.kind === 'ROOM_NIGHT' && pkg.hotel) {
    const night = pkg.hotel.nights.find((candidate) => candidate.sku === soldOutSku)?.night;
    return `${pkg.hotel.roomType.name} is sold out${night ? ` on ${formatDay(night)}` : ''}.`;
  }
  const addOn = pkg.addOns.find(({ addOn }) => line?.refId === addOn.id)?.addOn;
  return `${addOn?.name ?? 'An item in your package'} is sold out.`;
}
