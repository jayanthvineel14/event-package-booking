import { Injectable } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import { nightsOfStay, type IsoDate } from '../common/dates.js';
import { DomainError } from '../common/errors.js';
import { CatalogRepository } from './catalog.repository.js';
import { sku, type InventoryLevel, type RaceEvent } from './catalog.types.js';

const available = (level: InventoryLevel | undefined) =>
  level ? Math.max(0, level.capacity - level.held - level.sold) : 0;

@Injectable()
export class CatalogService {
  constructor(
    private readonly catalog: CatalogRepository,
    private readonly config: AppConfig,
  ) {}

  async requireEvent(eventId: string): Promise<RaceEvent> {
    const event = await this.catalog.findEvent(eventId);
    if (!event) {
      throw new DomainError(404, 'NOT_FOUND', 'Event not found.');
    }
    return event;
  }

  listEvents(): Promise<RaceEvent[]> {
    return this.catalog.listEvents();
  }

  /** Everything the package builder needs for one event, with live availability. */
  async eventDetail(eventId: string) {
    const event = await this.requireEvent(eventId);
    const [sessions, tiers, products, roomTypes, addOns, windows, inventory] = await Promise.all([
      this.catalog.sessions(event.id),
      this.catalog.passTiers(event.id),
      this.catalog.passProducts(event.id),
      this.catalog.roomTypes(event.id),
      this.catalog.addOns(event.id),
      this.catalog.saleWindows(event.id),
      this.catalog.eventInventory(event.id),
    ]);
    const bySku = new Map(inventory.map((level) => [level.sku, level]));
    const nights = await this.catalog.roomNights(roomTypes.map((room) => room.id));
    return {
      event,
      sessions,
      passTiers: tiers,
      passProducts: products.map((product) => ({
        ...product,
        available: available(bySku.get(sku.pass(product.id))),
      })),
      roomTypes: roomTypes.map((room) => {
        const rates = nights.filter((night) => night.roomTypeId === room.id);
        return {
          ...room,
          fromRateCents: rates.length ? Math.min(...rates.map((night) => night.rateCents)) : null,
          firstNight: rates[0]?.night ?? null,
          lastNight: rates.at(-1)?.night ?? null,
        };
      }),
      addOns: addOns.map((addOn) => ({
        ...addOn,
        available: available(bySku.get(sku.addOn(addOn.id))),
      })),
      saleWindows: windows.map(({ id, name, audience, minLoyaltyTier, startsAt, endsAt }) => ({
        id,
        name,
        audience,
        minLoyaltyTier,
        startsAt,
        endsAt,
      })),
      pricingPolicy: this.config.pricing,
      rules: {
        adultAge: this.config.rules.adultAge,
        flightArrivalBufferMinutes: this.config.rules.flightArrivalBufferMinutes,
        flightDepartureBufferMinutes: this.config.rules.flightDepartureBufferMinutes,
        travelDocumentValidityMonths: this.config.rules.travelDocumentValidityMonths,
        holdTtlSeconds: this.config.holdTtlSeconds,
      },
    };
  }

  /** Nightly rates and the number of rooms bookable for every night of a stay. */
  async hotelAvailability(eventId: string, checkIn: IsoDate, checkOut: IsoDate) {
    const event = await this.requireEvent(eventId);
    if (checkOut <= checkIn) {
      throw new DomainError(400, 'VALIDATION_FAILED', 'Check-out must be after check-in.');
    }
    const stay = nightsOfStay(checkIn, checkOut);
    const roomTypes = await this.catalog.roomTypes(event.id);
    const nights = (await this.catalog.roomNights(roomTypes.map((room) => room.id))).filter(
      (night) => stay.includes(night.night),
    );
    const levels = new Map(
      (await this.catalog.inventory(nights.map((night) => night.sku))).map((level) => [
        level.sku,
        level,
      ]),
    );
    return roomTypes.map((room) => {
      const roomNights = stay.map((night) => {
        const rate = nights.find(
          (candidate) => candidate.roomTypeId === room.id && candidate.night === night,
        );
        return {
          night,
          rateCents: rate?.rateCents ?? null,
          available: rate ? available(levels.get(rate.sku)) : 0,
        };
      });
      const sellable = roomNights.every((night) => night.rateCents !== null);
      return {
        roomType: room,
        nights: roomNights,
        roomsAvailable: sellable ? Math.min(...roomNights.map((night) => night.available)) : 0,
        totalPerRoomCents: sellable
          ? roomNights.reduce((sum, night) => sum + (night.rateCents ?? 0), 0)
          : null,
      };
    });
  }
}
