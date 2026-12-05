import { randomUUID } from 'node:crypto';
import { BookingsRepository } from '../../src/bookings/bookings.repository.js';
import { BookingsService } from '../../src/bookings/bookings.service.js';
import { OutboxPublisherService } from '../../src/outbox/outbox-publisher.service.js';
import { rejected, unavailable } from '../support/fakes.js';
import { startTestApp, type TestApp, type TestCustomer } from '../support/test-app.js';

describe('booking saga against PostgreSQL', () => {
  let t: TestApp;
  const passSku = () => `PASS:${t.id('premium-3day')}`;
  const roomSku = () => `ROOM:${t.id('two-queen')}:2027-11-20`;

  beforeAll(async () => {
    t = await startTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  afterEach(() => {
    t.clock.set(new Date('2027-06-01T12:00:00Z'));
  });

  async function holdFullPackage(customer: TestCustomer, name: string) {
    const hold = await t.createHold(
      customer,
      t.packageRequest({ travellerNames: [name], withHotel: true, withFlight: true }),
    );
    expect(hold.status).toBe(201);
    return hold.body as { id: string; price: { totalCents: number } };
  }

  async function holdStatus(holdId: string): Promise<string> {
    const { rows } = await t.db.query<{ status: string }>(
      'SELECT status FROM holds WHERE id = $1',
      [holdId],
    );
    return rows[0]!.status;
  }

  async function transitions(bookingId: string) {
    return (await t.get(BookingsRepository).transitions(bookingId)).map((row) => row.to);
  }

  it('confirms a full package and writes outbox events in the same transaction', async () => {
    const customer = await t.createCustomer();
    const before = await t.inventory(passSku());
    const hold = await holdFullPackage(customer, 'Happy Path');
    const booking = await t.checkout(customer, hold.id);
    expect(booking.status).toBe(201);
    expect(booking.body).toEqual(
      expect.objectContaining({
        status: 'CONFIRMED',
        amountCents: hold.price.totalCents,
        failure: null,
      }),
    );
    expect(booking.body.reference).toMatch(/^BK-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    expect(await t.inventory(passSku())).toEqual({ ...before, sold: before.sold + 1 });
    expect(await holdStatus(hold.id)).toBe('CONVERTED');
    expect(t.supplier.holdFor(hold.id)?.status).toBe('CONFIRMED');
    expect(await transitions(booking.body.id)).toEqual([
      'STARTED',
      'PAYMENT_AUTHORIZED',
      'INVENTORY_CONFIRMED',
      'FLIGHT_CONFIRMED',
      'CONFIRMED',
    ]);

    const { rows } = await t.db.query<{ topic: string; payload: { holders?: unknown[] } }>(
      'SELECT topic, payload FROM outbox WHERE aggregate_id = $1 ORDER BY id',
      [booking.body.id],
    );
    expect(rows.map((row) => row.topic)).toEqual(['booking.confirmed', 'tickets.issue_requested']);
    expect(rows[1]?.payload.holders).toEqual([{ firstName: 'Happy', lastName: 'Path' }]);
  });

  it('compensates an airline failure: flight released, stock returned, authorization voided', async () => {
    const customer = await t.createCustomer();
    const passBefore = await t.inventory(passSku());
    const roomBefore = await t.inventory(roomSku());
    const hold = await holdFullPackage(customer, 'Airline Down');
    t.supplier.failNext('confirmHold', rejected('HOLD_EXPIRED'));

    const booking = await t.checkout(customer, hold.id);
    expect(booking.body.status).toBe('FAILED');
    expect(booking.body.failure.code).toBe('FLIGHT_CONFIRMATION_FAILED');
    expect(await t.inventory(passSku())).toEqual(passBefore);
    expect(await t.inventory(roomSku())).toEqual(roomBefore);
    expect(await holdStatus(hold.id)).toBe('RELEASED');
    expect(t.supplier.holdFor(hold.id)?.status).toBe('RELEASED');
    const authorization = [...t.payments.authorizations.values()].at(-1);
    expect(authorization?.status).toBe('VOIDED');
    expect(await transitions(booking.body.id)).toEqual([
      'STARTED',
      'PAYMENT_AUTHORIZED',
      'INVENTORY_CONFIRMED',
      'COMPENSATING',
      'FAILED',
    ]);
    // The traveller can book again: the claim was released with the hold.
    expect((await holdFullPackage(customer, 'Airline Down')).id).toBeDefined();
  });

  it('compensates a capture failure by cancelling the ticketed flight and refunding nothing', async () => {
    const customer = await t.createCustomer();
    const before = await t.inventory(passSku());
    const hold = await holdFullPackage(customer, 'Capture Fails');
    t.payments.failNext('capture', rejected('NOT_CAPTURABLE'));
    const booking = await t.checkout(customer, hold.id);
    expect(booking.body.failure.code).toBe('PAYMENT_CAPTURE_FAILED');
    expect(t.supplier.holdFor(hold.id)?.status).toBe('CANCELLED');
    expect(await t.inventory(passSku())).toEqual(before);
    expect([...t.payments.authorizations.values()].at(-1)?.status).toBe('VOIDED');
  });

  it('keeps the hold after a decline and confirms with another card', async () => {
    const customer = await t.createCustomer();
    const before = await t.inventory(passSku());
    const hold = await holdFullPackage(customer, 'Declined Once');
    const declined = await t.checkout(customer, hold.id, 'tok_declined');
    expect(declined.body.status).toBe('FAILED');
    expect(declined.body.failure.code).toBe('PAYMENT_DECLINED');
    expect(await holdStatus(hold.id)).toBe('ACTIVE');
    expect((await t.inventory(passSku())).held).toBe(before.held + 1);

    const retry = await t.checkout(customer, hold.id, 'tok_mastercard');
    expect(retry.body.status).toBe('CONFIRMED');
    expect(retry.body.id).not.toBe(declined.body.id);
  });

  it('retries a timed-out airline call with the same key and confirms', async () => {
    const customer = await t.createCustomer();
    const hold = await holdFullPackage(customer, 'Slow Airline');
    t.supplier.failNext('confirmHold', unavailable, 2);
    const booking = await t.checkout(customer, hold.id);
    expect(booking.body.status).toBe('CONFIRMED');
  });

  it('leaves a booking COMPENSATING when an undo fails, and the recovery worker finishes it', async () => {
    const customer = await t.createCustomer();
    const before = await t.inventory(passSku());
    const hold = await holdFullPackage(customer, 'Void Retry');
    t.supplier.failNext('confirmHold', rejected('HOLD_EXPIRED'));
    t.payments.failNext('void', unavailable, 3);

    const booking = await t.checkout(customer, hold.id);
    expect(booking.body.status).toBe('COMPENSATING');
    expect(await t.inventory(passSku())).toEqual(before);
    expect([...t.payments.authorizations.values()].at(-1)?.status).toBe('AUTHORIZED');

    const service = t.get(BookingsService);
    expect(await service.recoverStale()).toBe(0); // lease still held
    t.clock.advanceSeconds(61);
    expect(await service.recoverStale()).toBe(1);
    expect(
      (await t.request('GET', `/bookings/${booking.body.id}`, { token: customer.token })).body
        .status,
    ).toBe('FAILED');
    expect([...t.payments.authorizations.values()].at(-1)?.status).toBe('VOIDED');
  });

  it('resumes a booking whose process stopped after authorizing, without re-authorizing', async () => {
    const customer = await t.createCustomer();
    const hold = await holdFullPackage(customer, 'Crash Recovery');
    // Simulate a crash: the hold was claimed and the payment authorized, then the process died.
    const bookingId = randomUUID();
    const { authorizationId } = await t.payments.authorize(
      { amountCents: hold.price.totalCents, paymentToken: 'tok_visa' },
      `${bookingId}:authorize`,
    );
    await t.db.query(`UPDATE holds SET status = 'CHECKOUT' WHERE id = $1`, [hold.id]);
    await t.db.query(
      `INSERT INTO bookings (id, reference, hold_id, customer_id, event_id, status, has_flight, amount_cents,
                             currency, payment_token, payment_authorization_id, lease_until, created_at, updated_at)
       VALUES ($1, 'BK-CRSH-0001', $2, $3, $4, 'PAYMENT_AUTHORIZED', true, $5, 'USD', 'tok_visa', $6, $7, $7, $7)`,
      [
        bookingId,
        hold.id,
        customer.id,
        t.catalog.event.id,
        hold.price.totalCents,
        authorizationId,
        t.clock.now(),
      ],
    );
    const authorizations = t.payments.effects.filter((effect) => effect === 'authorize').length;

    t.clock.advanceSeconds(1);
    expect(await t.get(BookingsService).recoverStale()).toBe(1);
    const recovered = await t.request('GET', `/bookings/${bookingId}`, { token: customer.token });
    expect(recovered.body.status).toBe('CONFIRMED');
    expect(t.payments.effects.filter((effect) => effect === 'authorize').length).toBe(
      authorizations,
    );
    expect(t.payments.authorizations.get(authorizationId)?.status).toBe('CAPTURED');
  });

  it('allows only one live booking per hold', async () => {
    const customer = await t.createCustomer();
    const hold = await holdFullPackage(customer, 'Two Tabs');
    const responses = await Promise.all([
      t.checkout(customer, hold.id),
      t.checkout(customer, hold.id),
    ]);
    const confirmed = responses.filter((response) => response.status === 201);
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]?.body.status).toBe('CONFIRMED');
    const refused = responses.find((response) => response.status !== 201);
    expect(refused?.status).toBe(409);
    // Depending on timing the loser sees the saga running or already finished.
    expect(['CHECKOUT_IN_PROGRESS', 'HOLD_ALREADY_BOOKED']).toContain(refused?.body.error.code);
    const { rows } = await t.db.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM bookings WHERE hold_id = $1',
      [hold.id],
    );
    expect(rows[0]?.count).toBe(1);
  });

  describe('outbox delivery', () => {
    it('publishes pending events and retries failures with backoff', async () => {
      const publisher = t.get(OutboxPublisherService);
      // Earlier tests ran at later fake times; move past them and drain what they left.
      t.clock.advanceSeconds(3_600);
      await publisher.publishDue(1_000);
      const customer = await t.createCustomer();
      const hold = await t.createHold(
        customer,
        t.packageRequest({ travellerNames: ['Outbox Owen'] }),
      );
      const booking = await t.checkout(customer, hold.body.id);

      t.publisher.failuresLeft = 1;
      const first = await publisher.publishDue();
      expect(first).toEqual({ published: 1, failed: 1 });
      const { rows } = await t.db.query<{ attempts: number; availableAt: Date }>(
        `SELECT attempts, available_at AS "availableAt" FROM outbox WHERE published_at IS NULL AND aggregate_id = $1`,
        [booking.body.id],
      );
      expect(rows).toEqual([
        { attempts: 1, availableAt: new Date(t.clock.now().getTime() + 1_000) },
      ]);

      expect(await publisher.publishDue()).toEqual({ published: 0, failed: 0 });
      t.clock.advanceSeconds(2);
      expect(await publisher.publishDue()).toEqual({ published: 1, failed: 0 });
      const topics = t.publisher.published
        .filter((record) => record.aggregateId === booking.body.id)
        .map((record) => record.topic);
      expect(topics.sort()).toEqual(['booking.confirmed', 'tickets.issue_requested']);
    });
  });
});
