import { startTestApp, type TestApp } from '../support/test-app.js';

describe('API surface', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startTestApp({ env: { DEMO_LOGIN_ENABLED: 'true' } });
  });

  afterAll(async () => {
    await t.close();
  });

  it('reports health without authentication', async () => {
    expect((await t.request('GET', '/health')).body).toEqual({ status: 'ok', database: 'up' });
  });

  it('requires a valid bearer token for customer routes', async () => {
    expect((await t.request('GET', '/me')).status).toBe(401);
    const forged = await t.request('GET', '/me', { token: 'eyJ0eXAiOiJhY2Nlc3MifQ.bad' });
    expect(forged.status).toBe(401);
    expect(forged.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('signs in demo accounts only', async () => {
    await t.createCustomer({ email: 'not.demo@example.com' });
    await t.db.query(
      `UPDATE customers SET is_demo_account = true WHERE email = 'not.demo@example.com'`,
    );
    const login = await t.request('POST', '/auth/demo-login', {
      body: { email: 'NOT.DEMO@example.com' },
    });
    expect(login.status).toBe(200);
    expect((await t.request('GET', '/me', { token: login.body.token })).body.email).toBe(
      'not.demo@example.com',
    );
    expect(
      (await t.request('POST', '/auth/demo-login', { body: { email: 'nobody@example.com' } }))
        .status,
    ).toBe(401);
  });

  it('serves the event catalog with live availability', async () => {
    const detail = await t.request('GET', `/events/${t.catalog.event.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.sessions).toHaveLength(5);
    expect(detail.body.passTiers.map((tier: { code: string }) => tier.code)).toEqual([
      'GENERAL_GRANDSTAND',
      'PREMIUM_GRANDSTAND',
      'HOSPITALITY_CLUB',
      'PADDOCK_PRIVATE',
    ]);
    const premium = detail.body.passProducts.find(
      (p: { id: string }) => p.id === t.id('premium-3day'),
    );
    expect(premium.available).toBe(300);
    expect((await t.request('GET', '/events/unknown')).status).toBe(404);
  });

  it('reports hotel availability and rates per night', async () => {
    const response = await t.request(
      'GET',
      `/events/${t.catalog.event.id}/hotel-availability?checkIn=2027-11-18&checkOut=2027-11-21`,
    );
    const suite = response.body.find(
      (row: { roomType: { id: string } }) => row.roomType.id === t.id('strip-suite'),
    );
    expect(suite.nights).toHaveLength(3);
    expect(suite.roomsAvailable).toBe(20);
    expect(suite.totalPerRoomCents).toBe(
      suite.nights.reduce((sum: number, n: { rateCents: number }) => sum + n.rateCents, 0),
    );
    expect(
      (
        await t.request(
          'GET',
          `/events/${t.catalog.event.id}/hotel-availability?checkIn=2027-11-21&checkOut=2027-11-18`,
        )
      ).status,
    ).toBe(400);
  });

  it('searches flights through the supplier, anchored on the event airport', async () => {
    const customer = await t.createCustomer();
    const outbound = await t.request(
      'GET',
      `/flights/search?eventId=${t.catalog.event.id}&origin=yyz&date=2027-11-17&direction=outbound&passengers=2`,
      { token: customer.token },
    );
    expect(
      outbound.body.map(
        (offer: { origin: string; destination: string }) => `${offer.origin}-${offer.destination}`,
      ),
    ).toEqual(['YYZ-LAS']);
    const back = await t.request(
      'GET',
      `/flights/search?eventId=${t.catalog.event.id}&origin=YYZ&date=2027-11-21&direction=return&passengers=2`,
      { token: customer.token },
    );
    expect(
      back.body.map(
        (offer: { origin: string; destination: string }) => `${offer.origin}-${offer.destination}`,
      ),
    ).toEqual(['LAS-YYZ']);
  });

  it('quotes a package without reserving anything', async () => {
    const customer = await t.createCustomer();
    const sku = `PASS:${t.id('premium-3day')}`;
    const before = await t.inventory(sku);
    const quote = await t.request('POST', '/quotes', {
      token: customer.token,
      body: t.packageRequest({
        travellerNames: ['Quote Quinn', 'Quote Quill'],
        withHotel: true,
        withFlight: 'international',
      }),
    });
    expect(quote.status).toBe(200);
    expect(quote.body.valid).toBe(true);
    expect(quote.body.price.items.map((line: { code: string }) => line.code)).toEqual([
      'PASS',
      'ROOM',
      'FLIGHT',
    ]);
    expect(quote.body.price.discounts[0].code).toBe('BUNDLE_DISCOUNT');
    expect(await t.inventory(sku)).toEqual(before);
  });

  it('flags stock shortfalls in quotes', async () => {
    const customer = await t.createCustomer();
    await t.db.query(`UPDATE inventory SET capacity = held + sold WHERE sku = $1`, [
      `PASS:${t.id('paddock-race')}`,
    ]);
    const quote = await t.request('POST', '/quotes', {
      token: customer.token,
      body: t.packageRequest({
        passes: { productId: t.id('paddock-race'), quantity: 1 },
        travellerNames: ['Short Stock'],
      }),
    });
    expect(quote.body.violations).toEqual([
      expect.objectContaining({ code: 'INSUFFICIENT_INVENTORY', field: 'passes.quantity' }),
    ]);
  });

  describe('admin inventory', () => {
    it('lists stock with labels and refuses capacity below what is committed', async () => {
      const admin = await t.createCustomer({ role: 'ADMIN' });
      const customer = await t.createCustomer();
      expect(
        (
          await t.request('GET', `/admin/events/${t.catalog.event.id}/inventory`, {
            token: customer.token,
          })
        ).status,
      ).toBe(403);

      await t.createHold(
        customer,
        t.packageRequest({
          passes: { productId: t.id('ga-race'), quantity: 2 },
          travellerNames: ['Cap One', 'Cap Two'],
        }),
      );
      const view = await t.request('GET', `/admin/events/${t.catalog.event.id}/inventory`, {
        token: admin.token,
      });
      const row = view.body.rows.find((r: { sku: string }) => r.sku === `PASS:${t.id('ga-race')}`);
      expect(row).toEqual(
        expect.objectContaining({
          label: 'General Grandstand, race night',
          held: 2,
          available: row.capacity - 2,
        }),
      );
      expect(view.body.holdsByStatus.ACTIVE).toBeGreaterThanOrEqual(1);

      const sku = encodeURIComponent(`PASS:${t.id('ga-race')}`);
      const tooLow = await t.request('PATCH', `/admin/inventory/${sku}`, {
        token: admin.token,
        body: { capacity: 1 },
      });
      expect(tooLow.status).toBe(409);
      expect(tooLow.body.error.code).toBe('CAPACITY_BELOW_COMMITTED');
      const ok = await t.request('PATCH', `/admin/inventory/${sku}`, {
        token: admin.token,
        body: { capacity: 2 },
      });
      expect(ok.status).toBe(200);
      expect(
        (
          await t.request('PATCH', `/admin/inventory/NOPE`, {
            token: admin.token,
            body: { capacity: 2 },
          })
        ).status,
      ).toBe(404);
    });
  });
});
