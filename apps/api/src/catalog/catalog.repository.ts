import { Injectable } from '@nestjs/common';
import { Database, type Queryable } from '../database/database.js';
import type {
  AddOn,
  EventSession,
  InventoryLevel,
  OfferCode,
  PassProduct,
  PassTier,
  RaceEvent,
  RoomNight,
  RoomType,
  SaleWindow,
} from './catalog.types.js';

const EVENT_COLUMNS = `
  id, name, venue, city, time_zone AS "timeZone", first_day AS "firstDay", last_day AS "lastDay",
  race_day AS "raceDay", currency, destination_airport AS "destinationAirport",
  destination_country AS "destinationCountry", waiting_room_enabled AS "waitingRoomEnabled",
  waiting_room_capacity AS "waitingRoomCapacity", admission_ttl_seconds AS "admissionTtlSeconds"`;

const PASS_PRODUCT_COLUMNS = `
  id, event_id AS "eventId", tier, name, valid_days::text[] AS "validDays", price_cents AS "priceCents"`;

const INVENTORY_COLUMNS = `
  sku, event_id AS "eventId", kind, ref_id AS "refId", night, capacity, held, sold`;

/** Read access to catalog data. Every method accepts an optional transaction client. */
@Injectable()
export class CatalogRepository {
  constructor(private readonly db: Database) {}

  async listEvents(q: Queryable = this.db): Promise<RaceEvent[]> {
    const { rows } = await q.query<RaceEvent>(
      `SELECT ${EVENT_COLUMNS} FROM events ORDER BY first_day`,
    );
    return rows;
  }

  async findEvent(eventId: string, q: Queryable = this.db): Promise<RaceEvent | null> {
    const { rows } = await q.query<RaceEvent>(`SELECT ${EVENT_COLUMNS} FROM events WHERE id = $1`, [
      eventId,
    ]);
    return rows[0] ?? null;
  }

  async sessions(eventId: string, q: Queryable = this.db): Promise<EventSession[]> {
    const { rows } = await q.query<EventSession>(
      `SELECT id, event_id AS "eventId", kind, name, event_day AS "eventDay",
              starts_at AS "startsAt", ends_at AS "endsAt"
         FROM event_sessions WHERE event_id = $1 ORDER BY starts_at`,
      [eventId],
    );
    return rows;
  }

  async passTiers(eventId: string, q: Queryable = this.db): Promise<PassTier[]> {
    const { rows } = await q.query<PassTier>(
      `SELECT event_id AS "eventId", code, name, description, min_age AS "minAge",
              minors_require_adult AS "minorsRequireAdult", per_customer_limit AS "perCustomerLimit",
              sort_order AS "sortOrder"
         FROM pass_tiers WHERE event_id = $1 ORDER BY sort_order`,
      [eventId],
    );
    return rows;
  }

  async passProducts(eventId: string, q: Queryable = this.db): Promise<PassProduct[]> {
    const { rows } = await q.query<PassProduct>(
      `SELECT ${PASS_PRODUCT_COLUMNS} FROM pass_products WHERE event_id = $1 ORDER BY price_cents`,
      [eventId],
    );
    return rows;
  }

  async findPassProduct(productId: string, q: Queryable = this.db): Promise<PassProduct | null> {
    const { rows } = await q.query<PassProduct>(
      `SELECT ${PASS_PRODUCT_COLUMNS} FROM pass_products WHERE id = $1`,
      [productId],
    );
    return rows[0] ?? null;
  }

  async roomTypes(eventId: string, q: Queryable = this.db): Promise<RoomType[]> {
    const { rows } = await q.query<RoomType>(
      `SELECT id, event_id AS "eventId", name, description, max_occupancy AS "maxOccupancy"
         FROM room_types WHERE event_id = $1 ORDER BY max_occupancy, id`,
      [eventId],
    );
    return rows;
  }

  async roomNights(roomTypeIds: string[], q: Queryable = this.db): Promise<RoomNight[]> {
    const { rows } = await q.query<RoomNight>(
      `SELECT room_type_id AS "roomTypeId", night, rate_cents AS "rateCents", sku
         FROM room_nights WHERE room_type_id = ANY($1::text[]) ORDER BY room_type_id, night`,
      [roomTypeIds],
    );
    return rows;
  }

  async addOns(eventId: string, q: Queryable = this.db): Promise<AddOn[]> {
    const { rows } = await q.query<AddOn>(
      `SELECT id, event_id AS "eventId", kind, name, description, unit,
              max_quantity AS "maxQuantity", price_cents AS "priceCents"
         FROM add_ons WHERE event_id = $1 ORDER BY price_cents, id`,
      [eventId],
    );
    return rows;
  }

  async saleWindows(eventId: string, q: Queryable = this.db): Promise<SaleWindow[]> {
    const { rows } = await q.query<SaleWindow>(
      `SELECT id, event_id AS "eventId", name, audience, min_loyalty_tier AS "minLoyaltyTier",
              starts_at AS "startsAt", ends_at AS "endsAt"
         FROM sale_windows WHERE event_id = $1 ORDER BY starts_at`,
      [eventId],
    );
    return rows;
  }

  async findOfferCode(code: string, q: Queryable = this.db): Promise<OfferCode | null> {
    const { rows } = await q.query<OfferCode>(
      `SELECT code, event_id AS "eventId", partner_name AS "partnerName",
              sale_window_id AS "saleWindowId", active
         FROM offer_codes WHERE code = upper($1)`,
      [code],
    );
    return rows[0] ?? null;
  }

  async inventory(skus: string[], q: Queryable = this.db): Promise<InventoryLevel[]> {
    const { rows } = await q.query<InventoryLevel>(
      `SELECT ${INVENTORY_COLUMNS} FROM inventory WHERE sku = ANY($1::text[])`,
      [skus],
    );
    return rows;
  }

  async eventInventory(eventId: string, q: Queryable = this.db): Promise<InventoryLevel[]> {
    const { rows } = await q.query<InventoryLevel>(
      `SELECT ${INVENTORY_COLUMNS} FROM inventory WHERE event_id = $1 ORDER BY kind, ref_id, night`,
      [eventId],
    );
    return rows;
  }
}
