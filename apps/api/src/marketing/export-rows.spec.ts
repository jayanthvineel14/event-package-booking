import {
  EXPORT_COLUMNS,
  normalisedEmailHash,
  pseudonymousId,
  toCsv,
  toExportRows,
  type SegmentMember,
} from './export-rows.js';

const key = 'pseudonym-key-for-tests-0123456789abcdef';
const member: SegmentMember = {
  customerId: '9d5c1f7e-6c1b-4f6a-9d0e-1b2c3d4e5f60',
  email: ' Avery.Gold@Example.com ',
  loyaltyTier: 'GOLD',
  eventId: 'las-vegas-night-race',
  passTier: 'PREMIUM_GRANDSTAND',
  partySize: 2,
  referenceDate: '2027-06-01',
};

describe('marketing export rows', () => {
  it('exports only allow-listed columns for email offers', () => {
    const [row] = toExportRows([member], 'HOTEL_UPSELL', 'EMAIL', key);
    expect(Object.keys(row ?? {})).toEqual([...EXPORT_COLUMNS.EMAIL]);
    expect(row).toEqual(
      expect.objectContaining({
        email: member.email,
        segment: 'HOTEL_UPSELL',
        pass_tier: 'PREMIUM_GRANDSTAND',
        party_size: '2',
      }),
    );
    expect(JSON.stringify(row)).not.toContain(member.customerId);
  });

  it('exports only a hashed email for ad audiences', () => {
    const [row] = toExportRows([member], 'ABANDONED_HOLD', 'ADS', key);
    expect(row).toEqual({
      email_sha256: normalisedEmailHash('avery.gold@example.com'),
      segment: 'ABANDONED_HOLD',
      event_id: 'las-vegas-night-race',
    });
  });

  it('derives a stable pseudonym that depends on the key', () => {
    expect(pseudonymousId(member.customerId, key)).toBe(pseudonymousId(member.customerId, key));
    expect(pseudonymousId(member.customerId, key)).not.toBe(
      pseudonymousId(member.customerId, `${key}x`),
    );
    expect(pseudonymousId(member.customerId, key)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('writes RFC 4180 CSV and neutralises spreadsheet formulas', () => {
    const csv = toCsv(
      ['a', 'b'],
      [
        { a: 'plain', b: 'has,comma' },
        { a: '=HYPERLINK("x")', b: 'say "hi"' },
      ],
    );
    expect(csv).toBe('a,b\r\nplain,"has,comma"\r\n"\'=HYPERLINK(""x"")","say ""hi"""\r\n');
  });
});
