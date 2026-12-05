import { HoldsService } from '../../src/holds/holds.service.js';
import { rejected } from '../support/fakes.js';
import { startTestApp, type TestApp } from '../support/test-app.js';

describe('holds', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  afterEach(() => {
    t.clock.set(new Date('2027-06-01T12:00:00Z'));
  });

  describe('expiry', () => {
    it('expires an unpaid hold after its TTL, returns the stock and blocks checkout', async () => {
      const customer = await t.createCustomer();
      const passSku = `PASS:${t.id('premium-3day')}`;
      const before = await t.inventory(passSku);
      const hold = await t.createHold(
        customer,
        t.packageRequest({ travellerNames: ['Exp Iry'], withHotel: true, withFlight: true }),
      );
      expect(hold.status).toBe(201);
      expect((await t.inventory(passSku)).held).toBe(before.held + 1);

      // Ten minutes later the sweeper releases everything.
      t.clock.advanceSeconds(600);
      expect(await t.get(HoldsService).expireDue()).toBe(1);

      expect(await t.inventory(passSku)).toEqual(before);
      const room = await t.inventory(`ROOM:${t.id('two-queen')}:2027-11-20`);
      expect(room.held).toBe(0);
      expect(
        (await t.request('GET', `/holds/${hold.body.id}`, { token: customer.token })).body.status,
      ).toBe('EXPIRED');
      expect(t.supplier.holdFor(hold.body.id)?.status).toBe('RELEASED');

      const { rows } = await t.db.query<{ topic: string }>(
        `SELECT topic FROM outbox WHERE aggregate_id = $1`,
        [hold.body.id],
      );
      expect(rows.map((row) => row.topic)).toEqual(['hold.expired']);

      const late = await t.checkout(customer, hold.body.id);
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe('HOLD_EXPIRED');
    });

    it('refuses checkout once the expiry time passes, even before the sweeper runs', async () => {
      const customer = await t.createCustomer();
      const hold = await t.createHold(
        customer,
        t.packageRequest({ travellerNames: ['Not Swept'] }),
      );
      const paymentCalls = t.payments.calls.length;
      t.clock.advanceSeconds(601);
      const late = await t.checkout(customer, hold.body.id);
      expect(late.body.error.code).toBe('HOLD_EXPIRED');
      expect(t.payments.calls).toHaveLength(paymentCalls);
      expect(await t.get(HoldsService).expireDue()).toBe(1);
    });

    it('releases each hold exactly once when sweepers run concurrently', async () => {
      const sku = `PASS:${t.id('ga-3day')}`;
      const before = await t.inventory(sku);
      const customers = await t.createCustomers(20);
      await Promise.all(
        customers.map((customer, index) =>
          t.createHold(
            customer,
            t.packageRequest({
              passes: { productId: t.id('ga-3day'), quantity: 1 },
              travellerNames: [`Sweep Me${index}`],
            }),
          ),
        ),
      );
      expect((await t.inventory(sku)).held).toBe(before.held + 20);
      t.clock.advanceSeconds(601);
      const sweeper = t.get(HoldsService);
      const counts = await Promise.all([
        sweeper.expireDue(),
        sweeper.expireDue(),
        sweeper.expireDue(),
      ]);
      expect(counts.reduce((sum, count) => sum + count, 0)).toBe(20);
      expect(await t.inventory(sku)).toEqual(before);
    });

    it('caps the cart expiry at the airline hold expiry', async () => {
      t.supplier.holdTtlSeconds = 300;
      try {
        const customer = await t.createCustomer();
        const hold = await t.createHold(
          customer,
          t.packageRequest({ travellerNames: ['Short Fuse'], withFlight: true }),
        );
        expect(Date.parse(hold.body.expiresAt) - Date.parse(hold.body.serverTime)).toBe(300_000);
      } finally {
        t.supplier.holdTtlSeconds = 900;
      }
    });
  });

  it('lets a customer release a hold and start again', async () => {
    const customer = await t.createCustomer();
    const first = await t.createHold(
      customer,
      t.packageRequest({ travellerNames: ['Change Mind'] }),
    );
    const blocked = await t.createHold(
      customer,
      t.packageRequest({ travellerNames: ['Change Mind'] }),
    );
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toEqual(
      expect.objectContaining({ code: 'ACTIVE_HOLD_EXISTS', details: { holdId: first.body.id } }),
    );

    const released = await t.request('DELETE', `/holds/${first.body.id}`, {
      token: customer.token,
    });
    expect(released.body.status).toBe('RELEASED');
    expect(
      (await t.createHold(customer, t.packageRequest({ travellerNames: ['Change Mind'] }))).status,
    ).toBe(201);
  });

  it('does not reveal or release another customer’s hold', async () => {
    const owner = await t.createCustomer();
    const other = await t.createCustomer();
    const hold = await t.createHold(owner, t.packageRequest({ travellerNames: ['Private Hold'] }));
    expect((await t.request('GET', `/holds/${hold.body.id}`, { token: other.token })).status).toBe(
      404,
    );
    expect(
      (await t.request('DELETE', `/holds/${hold.body.id}`, { token: other.token })).status,
    ).toBe(404);
  });

  it('enforces per-customer limits across holds and bookings', async () => {
    const customer = await t.createCustomer();
    const paddock = t.id('paddock-3day');
    const first = await t.createHold(
      customer,
      t.packageRequest({
        passes: { productId: paddock, quantity: 2 },
        travellerNames: ['Pad One', 'Pad Two'],
      }),
    );
    expect((await t.checkout(customer, first.body.id)).body.status).toBe('CONFIRMED');

    const third = await t.createHold(
      customer,
      t.packageRequest({
        passes: { productId: paddock, quantity: 1 },
        travellerNames: ['Pad Three'],
      }),
    );
    expect(third.status).toBe(422);
    expect(third.body.error.violations).toEqual([
      expect.objectContaining({ code: 'PURCHASE_LIMIT_EXCEEDED' }),
    ]);
  });

  it('detects the same traveller booked twice for the event, across accounts', async () => {
    const first = await t.createCustomer();
    const second = await t.createCustomer();
    const hold = await t.createHold(first, t.packageRequest({ travellerNames: ['Dana Double'] }));
    expect(hold.status).toBe(201);

    const duplicate = await t.createHold(
      second,
      t.packageRequest({ travellerNames: ['dana DOUBLE'] }),
    );
    expect(duplicate.status).toBe(422);
    expect(duplicate.body.error.violations).toEqual([
      expect.objectContaining({ code: 'DUPLICATE_BOOKING', field: 'travellers.0' }),
    ]);

    await t.request('DELETE', `/holds/${hold.body.id}`, { token: first.token });
    expect(
      (await t.createHold(second, t.packageRequest({ travellerNames: ['Dana Double'] }))).status,
    ).toBe(201);
  });

  it('locks the price at hold time', async () => {
    const customer = await t.createCustomer();
    const hold = await t.createHold(
      customer,
      t.packageRequest({ travellerNames: ['Price Lock'], withHotel: true }),
    );
    await t.db.query('UPDATE pass_products SET price_cents = price_cents * 2 WHERE id = $1', [
      t.id('premium-3day'),
    ]);
    try {
      const booking = await t.checkout(customer, hold.body.id);
      expect(booking.body.status).toBe('CONFIRMED');
      expect(booking.body.amountCents).toBe(hold.body.price.totalCents);
    } finally {
      await t.db.query('UPDATE pass_products SET price_cents = price_cents / 2 WHERE id = $1', [
        t.id('premium-3day'),
      ]);
    }
  });

  it('releases everything when the airline cannot hold the seats', async () => {
    const customer = await t.createCustomer();
    const sku = `PASS:${t.id('premium-3day')}`;
    const before = await t.inventory(sku);
    t.supplier.failNext('createHold', rejected('SOLD_OUT'));
    const response = await t.createHold(
      customer,
      t.packageRequest({ travellerNames: ['No Seats'], withFlight: true }),
    );
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('FLIGHT_UNAVAILABLE');
    expect(await t.inventory(sku)).toEqual(before);
    // The failed attempt neither blocks a retry nor keeps the traveller claimed.
    expect(
      (
        await t.createHold(
          customer,
          t.packageRequest({ travellerNames: ['No Seats'], withFlight: true }),
        )
      ).status,
    ).toBe(201);
  });

  describe('eligibility at hold time', () => {
    it('keeps non-qualifying customers out of the pre-sale unless they have a partner code', async () => {
      const presale = await startTestApp({ publicSaleOpensAt: new Date('2027-07-01T00:00:00Z') });
      try {
        const silver = await presale.createCustomer({ loyaltyTier: 'SILVER' });
        const gold = await presale.createCustomer({ loyaltyTier: 'GOLD' });
        const denied = await presale.createHold(
          silver,
          presale.packageRequest({ travellerNames: ['Silver Fan'] }),
        );
        expect(denied.status).toBe(422);
        expect(denied.body.error.violations.map((v: { code: string }) => v.code)).toEqual([
          'PRESALE_ACCESS_REQUIRED',
        ]);

        const code = presale.catalog.offerCodes[0]!.code;
        const withCode = await presale.createHold(
          silver,
          presale.packageRequest({ travellerNames: ['Silver Fan'], offerCode: code.toLowerCase() }),
        );
        expect(withCode.status).toBe(201);
        expect(
          (await presale.createHold(gold, presale.packageRequest({ travellerNames: ['Gold Fan'] })))
            .status,
        ).toBe(201);
      } finally {
        await presale.close();
      }
    });

    it('returns every rule violation with a reason code and field', async () => {
      const customer = await t.createCustomer();
      const response = await t.createHold(
        customer,
        t.packageRequest({
          passes: { productId: t.id('club-3day'), quantity: 2 },
          travellerNames: ['Young Guest'],
          withFlight: 'international',
          hotel: {
            roomTypeId: t.id('deluxe-king'),
            checkIn: '2027-11-19',
            checkOut: '2027-11-20',
            rooms: 1,
          },
          travellers: [
            {
              firstName: 'Young',
              lastName: 'Guest',
              dateOfBirth: '2010-01-01',
              document: {
                type: 'PASSPORT',
                number: 'X1234567',
                issuingCountry: 'CA',
                expiresOn: '2028-01-01',
              },
            },
          ],
        }),
      );
      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe('PACKAGE_REJECTED');
      expect(response.body.error.violations.map((v: { code: string }) => v.code)).toEqual([
        'PARTY_SIZE_MISMATCH',
        'HOTEL_MUST_COVER_RACE_NIGHT',
        'PASS_DAYS_OUTSIDE_STAY',
        'AGE_RESTRICTED',
        'TRAVEL_DOCUMENT_EXPIRES_TOO_SOON',
      ]);
    });

    it('rejects malformed requests with field-level validation errors', async () => {
      const customer = await t.createCustomer();
      const response = await t.createHold(customer, {
        ...t.packageRequest(),
        passes: { productId: t.id('ga-3day'), quantity: 0 },
        travellers: [{ firstName: '', lastName: 'X', dateOfBirth: '1990-02-30' }],
      });
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_FAILED');
      expect(response.body.error.violations.map((v: { field: string }) => v.field).sort()).toEqual([
        'passes.quantity',
        'travellers.0.dateOfBirth',
        'travellers.0.firstName',
      ]);
    });
  });
});
