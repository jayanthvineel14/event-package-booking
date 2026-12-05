import { HoldsService } from '../../src/holds/holds.service.js';
import { startTestApp, type TestApp, type TestCustomer } from '../support/test-app.js';

describe('marketing hand-off', () => {
  let t: TestApp;
  let admin: TestCustomer;

  beforeAll(async () => {
    // The loyalty pre-sale is in progress, so the presale-invite segment has a live window.
    t = await startTestApp({ publicSaleOpensAt: new Date('2027-07-01T00:00:00Z') });
    admin = await t.createCustomer({ role: 'ADMIN' });
  });

  afterAll(async () => {
    await t.close();
  });

  const exportSegment = (segment: string, channel: 'EMAIL' | 'ADS') =>
    t.request('POST', '/admin/marketing/exports', {
      token: admin.token,
      body: { eventId: t.catalog.event.id, segment, channel },
    });
  const partner = () => t.catalog.offerCodes[0]!.code;
  const download = async (exportId: string) =>
    (
      await t.request('GET', `/admin/marketing/exports/${exportId}/download`, {
        token: admin.token,
      })
    ).body as string;

  it('exports only opted-in customers, with no names or travel details', async () => {
    const abandonedOptIn = await t.createCustomer({
      optIn: true,
      email: 'abandoned.in@example.com',
    });
    const abandonedOptOut = await t.createCustomer({
      optIn: false,
      email: 'abandoned.out@example.com',
    });
    const passOnly = await t.createCustomer({ optIn: true, email: 'pass.only@example.com' });
    const withHotel = await t.createCustomer({ optIn: true, email: 'with.hotel@example.com' });
    await t.createCustomer({ optIn: true, loyaltyTier: 'GOLD', email: 'gold.member@example.com' });
    await t.createCustomer({
      optIn: false,
      loyaltyTier: 'PLATINUM',
      email: 'platinum.quiet@example.com',
    });

    await t.createHold(
      abandonedOptIn,
      t.packageRequest({ travellerNames: ['Abby Andon'], offerCode: partner() }),
    );
    await t.createHold(
      abandonedOptOut,
      t.packageRequest({ travellerNames: ['Otto Out'], offerCode: partner() }),
    );
    t.clock.advanceSeconds(601);
    await t.get(HoldsService).expireDue();
    t.clock.set(new Date('2027-06-01T12:00:00Z'));

    const passHold = await t.createHold(
      passOnly,
      t.packageRequest({ travellerNames: ['Paula Pass'], offerCode: partner() }),
    );
    expect((await t.checkout(passOnly, passHold.body.id)).body.status).toBe('CONFIRMED');
    const hotelHold = await t.createHold(
      withHotel,
      t.packageRequest({ travellerNames: ['Hugo Hotel'], withHotel: true, offerCode: partner() }),
    );
    expect((await t.checkout(withHotel, hotelHold.body.id)).body.status).toBe('CONFIRMED');

    const abandoned = await exportSegment('ABANDONED_HOLD', 'EMAIL');
    expect(abandoned.status).toBe(201);
    expect(abandoned.body).toEqual(
      expect.objectContaining({ rowCount: 1, segment: 'ABANDONED_HOLD', channel: 'EMAIL' }),
    );
    const abandonedCsv = await download(abandoned.body.id);
    expect(abandonedCsv.split('\r\n')[0]).toBe(
      'subject_id,email,segment,event_id,loyalty_tier,pass_tier,party_size,reference_date',
    );
    expect(abandonedCsv).toContain('abandoned.in@example.com');
    expect(abandonedCsv).not.toContain('abandoned.out@example.com');
    expect(abandonedCsv).not.toContain('Abby');
    expect(abandonedCsv).not.toContain(abandonedOptIn.id);

    const upsell = await download((await exportSegment('HOTEL_UPSELL', 'EMAIL')).body.id);
    expect(upsell).toContain('pass.only@example.com');
    expect(upsell).not.toContain('with.hotel@example.com');

    const presale = await download((await exportSegment('LOYALTY_PRESALE', 'EMAIL')).body.id);
    expect(presale).toContain('gold.member@example.com');
    expect(presale).not.toContain('platinum.quiet@example.com');
    expect(presale).not.toContain('pass.only@example.com');

    const ads = await download((await exportSegment('ABANDONED_HOLD', 'ADS')).body.id);
    expect(ads.split('\r\n')[0]).toBe('email_sha256,segment,event_id');
    expect(ads).not.toContain('@');
  });

  it('announces each export on the outbox without the rows themselves', async () => {
    const created = await exportSegment('HOTEL_UPSELL', 'ADS');
    const { rows } = await t.db.query<{ topic: string; payload: Record<string, unknown> }>(
      'SELECT topic, payload FROM outbox WHERE aggregate_id = $1',
      [created.body.id],
    );
    expect(rows).toEqual([
      {
        topic: 'marketing.export_created',
        payload: expect.objectContaining({
          rowCount: created.body.rowCount,
          sha256: created.body.sha256,
        }),
      },
    ]);
    expect(JSON.stringify(rows[0]?.payload)).not.toContain('@');
    const listed = await t.request(
      'GET',
      `/admin/marketing/exports?eventId=${t.catalog.event.id}`,
      { token: admin.token },
    );
    expect(listed.body.map((item: { id: string }) => item.id)).toContain(created.body.id);
  });

  it('respects consent changes immediately and keeps an audit trail', async () => {
    const customer = await t.createCustomer({
      optIn: false,
      loyaltyTier: 'GOLD',
      email: 'changes.mind@example.com',
    });
    const optIn = await t.request('PUT', '/me/marketing-consent', {
      token: customer.token,
      body: { optIn: true, source: 'BOOKING_REVIEW' },
    });
    expect(optIn.body.marketingOptIn).toBe(true);
    expect(await download((await exportSegment('LOYALTY_PRESALE', 'EMAIL')).body.id)).toContain(
      'changes.mind@example.com',
    );

    await t.request('PUT', '/me/marketing-consent', {
      token: customer.token,
      body: { optIn: false },
    });
    expect(await download((await exportSegment('LOYALTY_PRESALE', 'EMAIL')).body.id)).not.toContain(
      'changes.mind@example.com',
    );
    const { rows } = await t.db.query<{ optedIn: boolean; source: string }>(
      'SELECT opted_in AS "optedIn", source FROM marketing_consent_log WHERE customer_id = $1 ORDER BY id',
      [customer.id],
    );
    expect(rows).toEqual([
      { optedIn: true, source: 'BOOKING_REVIEW' },
      { optedIn: false, source: 'ACCOUNT_SETTINGS' },
    ]);
  });

  it('is restricted to administrators', async () => {
    const customer = await t.createCustomer();
    const response = await t.request('POST', '/admin/marketing/exports', {
      token: customer.token,
      body: { eventId: t.catalog.event.id, segment: 'HOTEL_UPSELL', channel: 'EMAIL' },
    });
    expect(response.status).toBe(403);
  });
});
