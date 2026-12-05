import { randomUUID } from 'node:crypto';
import { unavailable } from '../support/fakes.js';
import { startTestApp, type TestApp } from '../support/test-app.js';

describe('idempotent client requests', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startTestApp({ capacities: { 'las-vegas-night-race:paddock-race': 1 } });
  });

  afterAll(async () => {
    await t.close();
  });

  it('requires an Idempotency-Key on writes', async () => {
    const customer = await t.createCustomer();
    const response = await t.request('POST', '/holds', {
      token: customer.token,
      body: t.packageRequest(),
    });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('replays a hold for a retried request instead of reserving twice', async () => {
    const customer = await t.createCustomer();
    const sku = `PASS:${t.id('premium-3day')}`;
    const before = await t.inventory(sku);
    const key = randomUUID();
    const body = t.packageRequest({ travellerNames: ['Retry Rita'] });
    const first = await t.createHold(customer, body, key);
    const second = await t.createHold(customer, body, key);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.id).toBe(first.body.id);
    expect(second.headers.get('idempotent-replayed')).toBe('true');
    expect((await t.inventory(sku)).held).toBe(before.held + 1);
  });

  it('rejects a key reused with a different body', async () => {
    const customer = await t.createCustomer();
    const key = randomUUID();
    await t.createHold(customer, t.packageRequest({ travellerNames: ['Key Owner'] }), key);
    const reused = await t.createHold(
      customer,
      t.packageRequest({ travellerNames: ['Someone Else'] }),
      key,
    );
    expect(reused.status).toBe(422);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('scopes keys per customer', async () => {
    const key = randomUUID();
    const a = await t.createHold(
      await t.createCustomer(),
      t.packageRequest({ travellerNames: ['Scope Ann'] }),
      key,
    );
    const b = await t.createHold(
      await t.createCustomer(),
      t.packageRequest({ travellerNames: ['Scope Ben'] }),
      key,
    );
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.body.id).not.toBe(a.body.id);
  });

  it('lets only one of two simultaneous identical requests run', async () => {
    const customer = await t.createCustomer();
    const sku = `PASS:${t.id('premium-3day')}`;
    const before = await t.inventory(sku);
    const key = randomUUID();
    const body = t.packageRequest({ travellerNames: ['Double Click'] });
    const responses = await Promise.all([
      t.createHold(customer, body, key),
      t.createHold(customer, body, key),
    ]);
    const ids = new Set(responses.filter((r) => r.status === 201).map((r) => r.body.id));
    expect(ids.size).toBe(1);
    for (const response of responses.filter((r) => r.status !== 201)) {
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('REQUEST_IN_PROGRESS');
    }
    expect((await t.inventory(sku)).held).toBe(before.held + 1);
  });

  it('replays business rejections such as SOLD_OUT for the same key', async () => {
    const holder = await t.createCustomer();
    const latecomer = await t.createCustomer();
    const body = (name: string) =>
      t.packageRequest({
        passes: { productId: t.id('paddock-race'), quantity: 1 },
        travellerNames: [name],
      });
    expect((await t.createHold(holder, body('Last Seat'))).status).toBe(201);
    const key = randomUUID();
    const first = await t.createHold(latecomer, body('Too Late'), key);
    const replay = await t.createHold(latecomer, body('Too Late'), key);
    expect(first.status).toBe(409);
    expect(first.body.error.code).toBe('SOLD_OUT');
    expect(replay.status).toBe(409);
    expect(replay.body).toEqual(first.body);
    expect(replay.headers.get('idempotent-replayed')).toBe('true');
  });

  it('returns the same booking for a retried payment and charges once', async () => {
    const customer = await t.createCustomer();
    const hold = await t.createHold(
      customer,
      t.packageRequest({ travellerNames: ['Pay Once'], withFlight: true }),
    );
    const captures = t.payments.effects.filter((effect) => effect === 'capture').length;
    const key = randomUUID();
    const first = await t.checkout(customer, hold.body.id, 'tok_visa', key);
    const second = await t.checkout(customer, hold.body.id, 'tok_visa', key);
    expect(first.body.status).toBe('CONFIRMED');
    expect(second.body).toEqual(first.body);
    expect(t.payments.effects.filter((effect) => effect === 'capture').length).toBe(captures + 1);

    // A new key for the same hold is a new attempt, and the hold is already booked.
    const fresh = await t.checkout(customer, hold.body.id, 'tok_visa');
    expect(fresh.status).toBe(409);
    expect(fresh.body.error).toEqual(
      expect.objectContaining({
        code: 'HOLD_ALREADY_BOOKED',
        details: { bookingId: first.body.id },
      }),
    );
  });

  it('survives a lost PSP response: the retry reuses the provider key and captures once', async () => {
    const customer = await t.createCustomer();
    const hold = await t.createHold(
      customer,
      t.packageRequest({ travellerNames: ['Lost Response'] }),
    );
    const captures = t.payments.effects.filter((effect) => effect === 'capture').length;
    // The capture happens at the PSP, but the response is lost on the way back.
    t.payments.failNext('capture', unavailable, 1, 'after');
    const booking = await t.checkout(customer, hold.body.id);
    expect(booking.body.status).toBe('CONFIRMED');
    expect(t.payments.effects.filter((effect) => effect === 'capture').length).toBe(captures + 1);
  });
});
