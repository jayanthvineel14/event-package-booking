import { createHash, createHmac } from 'node:crypto';
import type { LoyaltyTier } from '../catalog/catalog.types.js';

export const MARKETING_SEGMENTS = ['ABANDONED_HOLD', 'HOTEL_UPSELL', 'LOYALTY_PRESALE'] as const;
export type MarketingSegment = (typeof MARKETING_SEGMENTS)[number];

export const EXPORT_CHANNELS = ['EMAIL', 'ADS'] as const;
export type ExportChannel = (typeof EXPORT_CHANNELS)[number];

/** What the segment queries return. Only consenting customers are ever selected. */
export interface SegmentMember {
  customerId: string;
  email: string;
  loyaltyTier: LoyaltyTier;
  eventId: string;
  passTier: string | null;
  partySize: number | null;
  referenceDate: string | null;
}

/**
 * Column allow-lists per channel. Names, dates of birth, travel documents, payment data and
 * internal ids are never exported. Email offers get the address; ad audiences get only the
 * SHA-256 of the normalised address, which is what ad platforms match on.
 */
export const EXPORT_COLUMNS = {
  EMAIL: [
    'subject_id',
    'email',
    'segment',
    'event_id',
    'loyalty_tier',
    'pass_tier',
    'party_size',
    'reference_date',
  ],
  ADS: ['email_sha256', 'segment', 'event_id'],
} as const satisfies Record<ExportChannel, readonly string[]>;

export type ExportRow = Record<string, string>;

/** Stable pseudonym so marketing can de-duplicate and suppress without seeing internal ids. */
export function pseudonymousId(customerId: string, key: string): string {
  return createHmac('sha256', key).update(customerId).digest('hex').slice(0, 32);
}

export function normalisedEmailHash(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

export function toExportRows(
  members: readonly SegmentMember[],
  segment: MarketingSegment,
  channel: ExportChannel,
  pseudonymKey: string,
): ExportRow[] {
  return members.map((member) => {
    const all: Record<string, string> = {
      subject_id: pseudonymousId(member.customerId, pseudonymKey),
      email: member.email,
      email_sha256: normalisedEmailHash(member.email),
      segment,
      event_id: member.eventId,
      loyalty_tier: member.loyaltyTier,
      pass_tier: member.passTier ?? '',
      party_size: member.partySize === null ? '' : String(member.partySize),
      reference_date: member.referenceDate ?? '',
    };
    return Object.fromEntries(EXPORT_COLUMNS[channel].map((column) => [column, all[column] ?? '']));
  });
}

function csvCell(value: string): string {
  // Quote when needed and neutralise spreadsheet formula injection.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(columns: readonly string[], rows: readonly ExportRow[]): string {
  const lines = [columns.join(',')];
  for (const row of rows) {
    lines.push(columns.map((column) => csvCell(row[column] ?? '')).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}
