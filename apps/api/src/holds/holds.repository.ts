import { Injectable } from '@nestjs/common';
import type { InventoryKind } from '../catalog/catalog.types.js';
import type { IsoDate } from '../common/dates.js';
import type { Queryable } from '../database/database.js';
import type { PriceBreakdown } from '../pricing/pricing.js';
import type { FareClass } from '../suppliers/supplier.types.js';

export const HOLD_STATUSES = [
  'PENDING',
  'ACTIVE',
  'CHECKOUT',
  'CONVERTED',
  'RELEASED',
  'EXPIRED',
  'FAILED',
] as const;
export type HoldStatus = (typeof HOLD_STATUSES)[number];

export interface FlightSummary {
  id: string;
  flightNumber: string;
  origin: string;
  destination: string;
  departAt: string;
  arriveAt: string;
}

export interface StoredFlight {
  outbound: FlightSummary;
  inbound: FlightSummary;
  fareClass: FareClass;
  international: boolean;
}

export interface HoldRecord {
  id: string;
  customerId: string;
  eventId: string;
  status: HoldStatus;
  partySize: number;
  offerCode: string | null;
  package: Record<string, unknown>;
  price: PriceBreakdown;
  totalCents: number;
  currency: string;
  flight: StoredFlight | null;
  flightHoldToken: string | null;
  flightHoldExpiresAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
  closeReason: string | null;
}

export interface HoldItem {
  sku: string;
  kind: InventoryKind;
  refId: string;
  quantity: number;
  unitPriceCents: number;
}

export interface HoldTraveller {
  position: number;
  firstName: string;
  lastName: string;
  dateOfBirth: IsoDate;
  documentType: string | null;
  documentCountry: string | null;
  documentLast4: string | null;
  documentExpiresOn: IsoDate | null;
  fingerprint: string;
}

export type NewHold = Omit<HoldRecord, 'closedAt' | 'closeReason' | 'updatedAt'>;

const COLUMNS = `id, customer_id AS "customerId", event_id AS "eventId", status,
  party_size AS "partySize", offer_code AS "offerCode", package, price, total_cents AS "totalCents",
  currency, flight, flight_hold_token AS "flightHoldToken",
  flight_hold_expires_at AS "flightHoldExpiresAt", expires_at AS "expiresAt",
  created_at AS "createdAt", updated_at AS "updatedAt", closed_at AS "closedAt",
  close_reason AS "closeReason"`;

@Injectable()
export class HoldsRepository {
  async find(q: Queryable, holdId: string): Promise<HoldRecord | null> {
    const { rows } = await q.query<HoldRecord>(`SELECT ${COLUMNS} FROM holds WHERE id = $1`, [
      holdId,
    ]);
    return rows[0] ?? null;
  }

  async findOpenForCustomer(
    q: Queryable,
    customerId: string,
    eventId: string,
  ): Promise<HoldRecord | null> {
    const { rows } = await q.query<HoldRecord>(
      `SELECT ${COLUMNS} FROM holds
        WHERE customer_id = $1 AND event_id = $2 AND status IN ('PENDING', 'ACTIVE', 'CHECKOUT')`,
      [customerId, eventId],
    );
    return rows[0] ?? null;
  }

  async insert(q: Queryable, hold: NewHold): Promise<void> {
    await q.query(
      `INSERT INTO holds (id, customer_id, event_id, status, party_size, offer_code, package, price,
                          total_cents, currency, flight, flight_hold_token, flight_hold_expires_at,
                          expires_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15)`,
      [
        hold.id,
        hold.customerId,
        hold.eventId,
        hold.status,
        hold.partySize,
        hold.offerCode,
        JSON.stringify(hold.package),
        JSON.stringify(hold.price),
        hold.totalCents,
        hold.currency,
        hold.flight ? JSON.stringify(hold.flight) : null,
        hold.flightHoldToken,
        hold.flightHoldExpiresAt,
        hold.expiresAt,
        hold.createdAt,
      ],
    );
  }

  async insertItems(q: Queryable, holdId: string, items: readonly HoldItem[]): Promise<void> {
    for (const item of items) {
      await q.query(
        `INSERT INTO hold_items (hold_id, sku, kind, ref_id, quantity, unit_price_cents)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [holdId, item.sku, item.kind, item.refId, item.quantity, item.unitPriceCents],
      );
    }
  }

  async insertTravellers(
    q: Queryable,
    holdId: string,
    travellers: readonly HoldTraveller[],
  ): Promise<void> {
    for (const t of travellers) {
      await q.query(
        `INSERT INTO hold_travellers (hold_id, position, first_name, last_name, date_of_birth,
                                      document_type, document_country, document_last4,
                                      document_expires_on, fingerprint)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          holdId,
          t.position,
          t.firstName,
          t.lastName,
          t.dateOfBirth,
          t.documentType,
          t.documentCountry,
          t.documentLast4,
          t.documentExpiresOn,
          t.fingerprint,
        ],
      );
    }
  }

  async items(q: Queryable, holdId: string): Promise<HoldItem[]> {
    const { rows } = await q.query<HoldItem>(
      `SELECT sku, kind, ref_id AS "refId", quantity, unit_price_cents AS "unitPriceCents"
         FROM hold_items WHERE hold_id = $1 ORDER BY sku`,
      [holdId],
    );
    return rows;
  }

  async travellers(q: Queryable, holdId: string): Promise<HoldTraveller[]> {
    const { rows } = await q.query<HoldTraveller>(
      `SELECT position, first_name AS "firstName", last_name AS "lastName",
              date_of_birth AS "dateOfBirth", document_type AS "documentType",
              document_country AS "documentCountry", document_last4 AS "documentLast4",
              document_expires_on AS "documentExpiresOn", fingerprint
         FROM hold_travellers WHERE hold_id = $1 ORDER BY position`,
      [holdId],
    );
    return rows;
  }

  /**
   * Claims each traveller for the event. Returns fingerprints already claimed by another hold;
   * the caller rolls back the transaction when any are returned.
   */
  async claimTravellers(
    q: Queryable,
    eventId: string,
    holdId: string,
    fingerprints: readonly string[],
  ): Promise<string[]> {
    const { rows } = await q.query<{ fingerprint: string }>(
      `INSERT INTO traveller_claims (event_id, fingerprint, hold_id)
       SELECT $1, fingerprint, $2 FROM unnest($3::text[]) AS fingerprint
       ON CONFLICT (event_id, fingerprint) DO NOTHING
       RETURNING fingerprint`,
      [eventId, holdId, fingerprints],
    );
    const claimed = new Set(rows.map((row) => row.fingerprint));
    return fingerprints.filter((fingerprint) => !claimed.has(fingerprint));
  }

  async releaseClaims(q: Queryable, holdId: string): Promise<void> {
    await q.query('DELETE FROM traveller_claims WHERE hold_id = $1', [holdId]);
  }

  /** Moves a PENDING hold (waiting on the airline) to ACTIVE with the supplier hold attached. */
  async activate(
    q: Queryable,
    holdId: string,
    patch: {
      flightHoldToken: string;
      flightHoldExpiresAt: Date;
      expiresAt: Date;
      price: PriceBreakdown;
      totalCents: number;
    },
    now: Date,
  ): Promise<boolean> {
    const { rowCount } = await q.query(
      `UPDATE holds
          SET status = 'ACTIVE', flight_hold_token = $2, flight_hold_expires_at = $3,
              expires_at = $4, price = $5, total_cents = $6, updated_at = $7
        WHERE id = $1 AND status = 'PENDING'`,
      [
        holdId,
        patch.flightHoldToken,
        patch.flightHoldExpiresAt,
        patch.expiresAt,
        JSON.stringify(patch.price),
        patch.totalCents,
        now,
      ],
    );
    return rowCount === 1;
  }

  /** Conditional status change; returns null if the hold was not in one of `from`. */
  async transition(
    q: Queryable,
    holdId: string,
    from: readonly HoldStatus[],
    to: HoldStatus,
    now: Date,
    closeReason?: string,
  ): Promise<HoldRecord | null> {
    const closing = ['CONVERTED', 'RELEASED', 'EXPIRED', 'FAILED'].includes(to);
    const { rows } = await q.query<HoldRecord>(
      `UPDATE holds
          SET status = $3, updated_at = $4,
              closed_at = CASE WHEN $5::boolean THEN $4::timestamptz ELSE NULL END,
              close_reason = CASE WHEN $5::boolean THEN $6::text ELSE NULL END
        WHERE id = $1 AND status = ANY($2::text[])
      RETURNING ${COLUMNS}`,
      [holdId, from, to, now, closing, closeReason ?? null],
    );
    return rows[0] ?? null;
  }

  /** Locks open holds past their expiry; concurrent sweepers skip each other's rows. */
  async lockExpired(q: Queryable, now: Date, limit: number): Promise<HoldRecord[]> {
    const { rows } = await q.query<HoldRecord>(
      `SELECT ${COLUMNS} FROM holds
        WHERE status IN ('PENDING', 'ACTIVE') AND expires_at <= $1
        ORDER BY expires_at
        LIMIT $2
        FOR UPDATE SKIP LOCKED`,
      [now, limit],
    );
    return rows;
  }
}
