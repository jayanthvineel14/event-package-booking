import { Injectable } from '@nestjs/common';
import { Database } from '../database/database.js';
import type { MarketingSegment, SegmentMember } from './export-rows.js';

const MEMBER_COLUMNS = `c.id AS "customerId", c.email, c.loyalty_tier AS "loyaltyTier"`;
const LOYALTY_ORDER = `ARRAY['NONE', 'SILVER', 'GOLD', 'PLATINUM']`;

/**
 * Audience queries for the marketing team. Every query requires an explicit opt-in
 * (customers.marketing_opt_in) and returns at most one row per customer.
 */
@Injectable()
export class SegmentsRepository {
  constructor(private readonly db: Database) {}

  async members(
    segment: MarketingSegment,
    eventId: string,
    now: Date,
    since: Date,
  ): Promise<SegmentMember[]> {
    switch (segment) {
      case 'ABANDONED_HOLD':
        return this.abandonedHolds(eventId, since);
      case 'HOTEL_UPSELL':
        return this.passHoldersWithoutHotel(eventId);
      case 'LOYALTY_PRESALE':
        return this.loyaltyPresaleInvites(eventId, now);
    }
  }

  /** Customers whose cart expired or was released and who have not booked since. */
  private async abandonedHolds(eventId: string, since: Date): Promise<SegmentMember[]> {
    const { rows } = await this.db.query<SegmentMember>(
      `SELECT DISTINCT ON (c.id) ${MEMBER_COLUMNS}, h.event_id AS "eventId", pp.tier AS "passTier",
              h.party_size AS "partySize",
              to_char(h.closed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "referenceDate"
         FROM holds h
         JOIN customers c ON c.id = h.customer_id
         LEFT JOIN hold_items hi ON hi.hold_id = h.id AND hi.kind = 'PASS'
         LEFT JOIN pass_products pp ON pp.id = hi.ref_id
        WHERE h.event_id = $1
          AND h.status IN ('EXPIRED', 'RELEASED')
          AND h.closed_at >= $2
          AND c.marketing_opt_in AND c.role = 'CUSTOMER'
          AND NOT EXISTS (
                SELECT 1 FROM holds later
                 WHERE later.customer_id = c.id AND later.event_id = h.event_id
                   AND later.status IN ('PENDING', 'ACTIVE', 'CHECKOUT', 'CONVERTED'))
        ORDER BY c.id, h.closed_at DESC`,
      [eventId, since],
    );
    return rows;
  }

  /** Confirmed pass holders with no hotel on any of their bookings for the event. */
  private async passHoldersWithoutHotel(eventId: string): Promise<SegmentMember[]> {
    const { rows } = await this.db.query<SegmentMember>(
      `SELECT DISTINCT ON (c.id) ${MEMBER_COLUMNS}, b.event_id AS "eventId", pp.tier AS "passTier",
              h.party_size AS "partySize",
              to_char(b.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "referenceDate"
         FROM bookings b
         JOIN holds h ON h.id = b.hold_id
         JOIN customers c ON c.id = b.customer_id
         JOIN hold_items hi ON hi.hold_id = h.id AND hi.kind = 'PASS'
         JOIN pass_products pp ON pp.id = hi.ref_id
        WHERE b.event_id = $1 AND b.status = 'CONFIRMED'
          AND c.marketing_opt_in AND c.role = 'CUSTOMER'
          AND NOT EXISTS (
                SELECT 1 FROM bookings other
                  JOIN hold_items room ON room.hold_id = other.hold_id AND room.kind = 'ROOM_NIGHT'
                 WHERE other.customer_id = c.id AND other.event_id = b.event_id
                   AND other.status = 'CONFIRMED')
        ORDER BY c.id, b.completed_at DESC`,
      [eventId],
    );
    return rows;
  }

  /** Loyalty members who qualify for a current or upcoming loyalty pre-sale and have not booked. */
  private async loyaltyPresaleInvites(eventId: string, now: Date): Promise<SegmentMember[]> {
    const { rows } = await this.db.query<SegmentMember>(
      `SELECT DISTINCT ON (c.id) ${MEMBER_COLUMNS}, w.event_id AS "eventId", NULL AS "passTier",
              NULL::int AS "partySize",
              to_char(w.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "referenceDate"
         FROM customers c
         JOIN sale_windows w
           ON w.event_id = $1 AND w.audience = 'LOYALTY' AND (w.ends_at IS NULL OR w.ends_at > $2)
        WHERE c.marketing_opt_in AND c.role = 'CUSTOMER'
          AND array_position(${LOYALTY_ORDER}, c.loyalty_tier) >= array_position(${LOYALTY_ORDER}, w.min_loyalty_tier)
          AND NOT EXISTS (
                SELECT 1 FROM bookings b
                 WHERE b.customer_id = c.id AND b.event_id = w.event_id AND b.status = 'CONFIRMED')
        ORDER BY c.id, w.starts_at`,
      [eventId, now],
    );
    return rows;
  }
}
