import { Injectable } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import { CatalogRepository } from '../catalog/catalog.repository.js';
import { sku, type InventoryKind } from '../catalog/catalog.types.js';
import { Clock } from '../common/clock.js';
import { localDate, nightsOfStay } from '../common/dates.js';
import { DomainError, type Violation } from '../common/errors.js';
import { checkTravellerEligibility } from '../eligibility/eligibility.rules.js';
import { pricePackage, type PriceBreakdown, type PricingInput } from '../pricing/pricing.js';
import {
  FlightSupplier,
  SupplierUnavailableError,
  type FlightOffer,
} from '../suppliers/supplier.types.js';
import { checkPackageRules } from './package-rules.js';
import type { PackageRequest, ResolvedFlight, ResolvedPackage } from './package.types.js';

export interface PackageLine {
  sku: string;
  kind: InventoryKind;
  refId: string;
  quantity: number;
  unitPriceCents: number;
}

const FARE_NAMES = { Y: 'Economy', W: 'Premium Economy', J: 'Business' } as const;

/** Inventory lines a package needs: one per pass product, room-night and add-on. */
export function packageLines(pkg: ResolvedPackage): PackageLine[] {
  const lines: PackageLine[] = [
    {
      sku: sku.pass(pkg.passProduct.id),
      kind: 'PASS',
      refId: pkg.passProduct.id,
      quantity: pkg.passQuantity,
      unitPriceCents: pkg.passProduct.priceCents,
    },
  ];
  if (pkg.hotel) {
    for (const night of pkg.hotel.nights) {
      lines.push({
        sku: night.sku,
        kind: 'ROOM_NIGHT',
        refId: pkg.hotel.roomType.id,
        quantity: pkg.hotel.rooms,
        unitPriceCents: night.rateCents,
      });
    }
  }
  for (const { addOn, quantity } of pkg.addOns) {
    lines.push({
      sku: sku.addOn(addOn.id),
      kind: 'ADD_ON',
      refId: addOn.id,
      quantity,
      unitPriceCents: addOn.priceCents,
    });
  }
  return lines;
}

export function flightLabel(flight: {
  outbound: { origin: string; destination: string };
  fareClass: ResolvedFlight['fareClass'];
}): string {
  const { outbound } = flight;
  return `Round trip ${outbound.origin}-${outbound.destination}-${outbound.origin}, ${FARE_NAMES[flight.fareClass]}`;
}

function fareCents(offer: FlightOffer, fareClass: ResolvedFlight['fareClass']): number {
  return offer.fares.find((fare) => fare.fareClass === fareClass)?.priceCents ?? 0;
}

/**
 * Turns a package request into a resolved package (catalog rows plus supplier flight data),
 * runs the structural and traveller rules, and prices it.
 */
@Injectable()
export class PackageEvaluator {
  constructor(
    private readonly catalog: CatalogRepository,
    private readonly supplier: FlightSupplier,
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  async resolve(
    request: PackageRequest,
  ): Promise<{ pkg: ResolvedPackage | null; violations: Violation[] }> {
    const violations: Violation[] = [];
    const notFound = (field: string, what: string) =>
      violations.push({ code: 'CATALOG_ITEM_NOT_FOUND', field, message: `${what} was not found.` });

    const event = await this.catalog.findEvent(request.eventId);
    if (!event) {
      notFound('eventId', 'The event');
      return { pkg: null, violations };
    }

    const [product, tiers, sessions, roomTypes, addOns, flight] = await Promise.all([
      this.catalog.findPassProduct(request.passes.productId),
      this.catalog.passTiers(event.id),
      this.catalog.sessions(event.id),
      request.hotel ? this.catalog.roomTypes(event.id) : Promise.resolve([]),
      this.catalog.addOns(event.id),
      request.flight ? this.resolveFlight(request.flight) : Promise.resolve(null),
    ]);

    const tier =
      product && product.eventId === event.id
        ? tiers.find((t) => t.code === product.tier)
        : undefined;
    if (!product || !tier) {
      notFound('passes.productId', 'The selected pass');
    }

    let hotel: ResolvedPackage['hotel'] = null;
    if (request.hotel) {
      const roomType = roomTypes.find((room) => room.id === request.hotel?.roomTypeId);
      if (!roomType) {
        notFound('hotel.roomTypeId', 'The selected room type');
      } else {
        const stay = new Set(
          request.hotel.checkOut > request.hotel.checkIn
            ? nightsOfStay(request.hotel.checkIn, request.hotel.checkOut)
            : [],
        );
        const nights = (await this.catalog.roomNights([roomType.id])).filter((n) =>
          stay.has(n.night),
        );
        hotel = {
          roomType,
          checkIn: request.hotel.checkIn,
          checkOut: request.hotel.checkOut,
          rooms: request.hotel.rooms,
          nights,
        };
      }
    }

    const resolvedAddOns: ResolvedPackage['addOns'] = [];
    request.addOns.forEach((selection, index) => {
      const addOn = addOns.find((candidate) => candidate.id === selection.addOnId);
      if (!addOn) {
        notFound(`addOns.${index}.addOnId`, 'The selected add-on');
      } else {
        resolvedAddOns.push({ addOn, quantity: selection.quantity });
      }
    });

    if (request.flight && flight && 'missing' in flight) {
      for (const field of flight.missing) {
        violations.push({
          code: 'FLIGHT_NOT_FOUND',
          field: `flight.${field}`,
          message: 'The selected flight is no longer offered. Search again.',
        });
      }
    }

    if (violations.length > 0 || !product || !tier) {
      return { pkg: null, violations };
    }
    return {
      pkg: {
        event,
        sessions,
        tier,
        passProduct: product,
        passQuantity: request.passes.quantity,
        hotel,
        flight: flight && !('missing' in flight) ? flight : null,
        addOns: resolvedAddOns,
        travellers: request.travellers,
        offerCode: request.offerCode ?? null,
      },
      violations,
    };
  }

  /** Package composition rules plus age and travel-document eligibility. */
  checkRules(pkg: ResolvedPackage): Violation[] {
    const today = localDate(this.clock.now(), pkg.event.timeZone);
    return [
      ...checkPackageRules(pkg, this.config.rules),
      ...checkTravellerEligibility(pkg, this.config.rules, today),
    ];
  }

  price(pkg: ResolvedPackage, heldFlightTotalCents?: number): PriceBreakdown {
    return pricePackage(this.pricingInput(pkg, heldFlightTotalCents), this.config.pricing);
  }

  private pricingInput(pkg: ResolvedPackage, heldFlightTotalCents?: number): PricingInput {
    return {
      currency: pkg.event.currency,
      pass: {
        name: pkg.passProduct.name,
        unitCents: pkg.passProduct.priceCents,
        quantity: pkg.passQuantity,
      },
      hotel: pkg.hotel
        ? {
            name: pkg.hotel.roomType.name,
            rooms: pkg.hotel.rooms,
            checkIn: pkg.hotel.checkIn,
            checkOut: pkg.hotel.checkOut,
            nightlyRates: pkg.hotel.nights.map((night) => ({
              night: night.night,
              rateCents: night.rateCents,
            })),
          }
        : null,
      flight: pkg.flight
        ? {
            label: flightLabel(pkg.flight),
            passengers: pkg.travellers.length,
            outboundFareCents: fareCents(pkg.flight.outbound, pkg.flight.fareClass),
            returnFareCents: fareCents(pkg.flight.inbound, pkg.flight.fareClass),
            ...(heldFlightTotalCents === undefined ? {} : { heldTotalCents: heldFlightTotalCents }),
          }
        : null,
      addOns: pkg.addOns.map(({ addOn, quantity }) => ({
        name: addOn.name,
        unitCents: addOn.priceCents,
        quantity,
      })),
    };
  }

  private async resolveFlight(
    selection: NonNullable<PackageRequest['flight']>,
  ): Promise<ResolvedFlight | { missing: string[] }> {
    try {
      const [outbound, inbound] = await Promise.all([
        this.supplier.getFlight(selection.outboundFlightId),
        this.supplier.getFlight(selection.returnFlightId),
      ]);
      if (!outbound || !inbound) {
        return {
          missing: [
            ...(outbound ? [] : ['outboundFlightId']),
            ...(inbound ? [] : ['returnFlightId']),
          ],
        };
      }
      return {
        outbound,
        inbound,
        fareClass: selection.fareClass,
        international:
          outbound.originCountry !== outbound.destinationCountry ||
          inbound.originCountry !== inbound.destinationCountry,
      };
    } catch (error) {
      if (error instanceof SupplierUnavailableError) {
        throw new DomainError(
          502,
          'SUPPLIER_UNAVAILABLE',
          'Flight information is temporarily unavailable. Please try again.',
        );
      }
      throw error;
    }
  }
}
