import { sku } from '../catalog/catalog.types.js';
import type { Queryable } from '../database/database.js';
import type { CatalogData } from './demo-catalog.js';

/** Inserts a catalog and its inventory rows. Used by the demo seed and the integration tests. */
export async function insertCatalog(q: Queryable, data: CatalogData): Promise<void> {
  const e = data.event;
  await q.query(
    `INSERT INTO events (id, name, venue, city, time_zone, first_day, last_day, race_day, currency,
                         destination_airport, destination_country, waiting_room_enabled,
                         waiting_room_capacity, admission_ttl_seconds)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      e.id,
      e.name,
      e.venue,
      e.city,
      e.timeZone,
      e.firstDay,
      e.lastDay,
      e.raceDay,
      e.currency,
      e.destinationAirport,
      e.destinationCountry,
      e.waitingRoomEnabled,
      e.waitingRoomCapacity,
      e.admissionTtlSeconds,
    ],
  );
  for (const s of data.sessions) {
    await q.query(
      `INSERT INTO event_sessions (id, event_id, kind, name, event_day, starts_at, ends_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [s.id, s.eventId, s.kind, s.name, s.eventDay, s.startsAt, s.endsAt],
    );
  }
  for (const t of data.tiers) {
    await q.query(
      `INSERT INTO pass_tiers (event_id, code, name, description, min_age, minors_require_adult,
                               per_customer_limit, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        t.eventId,
        t.code,
        t.name,
        t.description,
        t.minAge,
        t.minorsRequireAdult,
        t.perCustomerLimit,
        t.sortOrder,
      ],
    );
  }
  for (const p of data.passProducts) {
    await q.query(
      `INSERT INTO pass_products (id, event_id, tier, name, valid_days, price_cents)
       VALUES ($1, $2, $3, $4, $5::date[], $6)`,
      [p.id, p.eventId, p.tier, p.name, p.validDays, p.priceCents],
    );
    await insertInventory(q, sku.pass(p.id), e.id, 'PASS', p.id, null, p.capacity);
  }
  for (const r of data.roomTypes) {
    await q.query(
      `INSERT INTO room_types (id, event_id, name, description, max_occupancy) VALUES ($1, $2, $3, $4, $5)`,
      [r.id, r.eventId, r.name, r.description, r.maxOccupancy],
    );
  }
  for (const n of data.roomNights) {
    const room = data.roomTypes.find((type) => type.id === n.roomTypeId);
    const nightSku = sku.roomNight(n.roomTypeId, n.night);
    await insertInventory(
      q,
      nightSku,
      e.id,
      'ROOM_NIGHT',
      n.roomTypeId,
      n.night,
      room?.capacity ?? 0,
    );
    await q.query(
      `INSERT INTO room_nights (room_type_id, night, rate_cents, sku) VALUES ($1, $2, $3, $4)`,
      [n.roomTypeId, n.night, n.rateCents, nightSku],
    );
  }
  for (const a of data.addOns) {
    await q.query(
      `INSERT INTO add_ons (id, event_id, kind, name, description, unit, max_quantity, price_cents)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [a.id, a.eventId, a.kind, a.name, a.description, a.unit, a.maxQuantity, a.priceCents],
    );
    await insertInventory(q, sku.addOn(a.id), e.id, 'ADD_ON', a.id, null, a.capacity);
  }
  for (const w of data.saleWindows) {
    await q.query(
      `INSERT INTO sale_windows (id, event_id, name, audience, min_loyalty_tier, starts_at, ends_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [w.id, w.eventId, w.name, w.audience, w.minLoyaltyTier, w.startsAt, w.endsAt],
    );
  }
  for (const o of data.offerCodes) {
    await q.query(
      `INSERT INTO offer_codes (code, event_id, partner_name, sale_window_id, active) VALUES ($1, $2, $3, $4, $5)`,
      [o.code, o.eventId, o.partnerName, o.saleWindowId, o.active],
    );
  }
}

async function insertInventory(
  q: Queryable,
  inventorySku: string,
  eventId: string,
  kind: string,
  refId: string,
  night: string | null,
  capacity: number,
): Promise<void> {
  await q.query(
    `INSERT INTO inventory (sku, event_id, kind, ref_id, night, capacity) VALUES ($1, $2, $3, $4, $5, $6)`,
    [inventorySku, eventId, kind, refId, night, capacity],
  );
}
