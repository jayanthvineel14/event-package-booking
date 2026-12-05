import { WaitingRoomService } from '../../src/traffic/waiting-room.service.js';
import { CatalogRepository } from '../../src/catalog/catalog.repository.js';
import { startTestApp, type TestApp, type TestCustomer } from '../support/test-app.js';

describe('on-sale traffic controls', () => {
  describe('rate limiting', () => {
    let t: TestApp;

    beforeAll(async () => {
      // Two writes per burst, refilled at six per minute (one every ten seconds).
      t = await startTestApp({
        env: { RATE_LIMIT_WRITE_CAPACITY: '2', RATE_LIMIT_WRITE_REFILL_PER_MINUTE: '6' },
      });
    });

    afterAll(async () => {
      await t.close();
    });

    it('limits bursts per customer and per endpoint, with Retry-After', async () => {
      const customer = await t.createCustomer();
      const neighbour = await t.createCustomer();
      const attempt = (who: TestCustomer, name: string) =>
        t.createHold(who, t.packageRequest({ travellerNames: [name] }));

      expect((await attempt(customer, 'Burst One')).status).toBe(201);
      expect((await attempt(customer, 'Burst Two')).status).toBe(409); // already has a hold, but counted
      const limited = await attempt(customer, 'Burst Three');
      expect(limited.status).toBe(429);
      expect(limited.body.error.code).toBe('RATE_LIMITED');
      expect(limited.headers.get('retry-after')).toBe('10');

      // Other customers and other endpoints have their own buckets.
      expect((await attempt(neighbour, 'Neighbour')).status).toBe(201);
      expect((await t.request('GET', '/me', { token: customer.token })).status).toBe(200);

      t.clock.advanceSeconds(10);
      expect((await attempt(customer, 'Burst Four')).status).not.toBe(429);
    });
  });

  describe('waiting room', () => {
    let t: TestApp;
    let room: WaitingRoomService;
    const event = async () => (await t.get(CatalogRepository).findEvent(t.catalog.event.id))!;
    const join = (customer: TestCustomer) =>
      t.request('POST', `/events/${t.catalog.event.id}/queue`, { token: customer.token });
    const status = (customer: TestCustomer) =>
      t.request('GET', `/events/${t.catalog.event.id}/queue`, { token: customer.token });
    const hold = (customer: TestCustomer, name: string, queueToken?: string) =>
      t.request('POST', '/holds', {
        token: customer.token,
        body: t.packageRequest({ travellerNames: [name] }),
        headers: {
          'idempotency-key': crypto.randomUUID(),
          ...(queueToken ? { 'x-queue-token': queueToken } : {}),
        },
      });

    beforeAll(async () => {
      t = await startTestApp();
      room = t.get(WaitingRoomService);
    });

    afterAll(async () => {
      await t.close();
    });

    it('is not required while the room is off', async () => {
      const customer = await t.createCustomer();
      expect((await join(customer)).body).toEqual(
        expect.objectContaining({ status: 'NOT_REQUIRED', queueToken: null }),
      );
      expect((await hold(customer, 'Room Off')).status).toBe(201);
    });

    it('admits shoppers in order up to capacity and gates hold creation', async () => {
      const admin = await t.createCustomer({ role: 'ADMIN' });
      const configured = await t.request(
        'PUT',
        `/admin/events/${t.catalog.event.id}/waiting-room`,
        {
          token: admin.token,
          body: { enabled: true, capacity: 2, admissionTtlSeconds: 300 },
        },
      );
      expect(configured.body).toEqual(expect.objectContaining({ enabled: true, capacity: 2 }));

      const [first, second, third] = [
        await t.createCustomer(),
        await t.createCustomer(),
        await t.createCustomer(),
      ];
      const a = (await join(first)).body;
      const b = (await join(second)).body;
      const c = (await join(third)).body;
      expect([a.status, b.status, c.status]).toEqual(['ADMITTED', 'ADMITTED', 'WAITING']);
      expect(c.position).toBe(1);

      // Joining again keeps your place.
      expect((await join(third)).body.position).toBe(1);

      const noToken = await hold(first, 'Queue One');
      expect(noToken.status).toBe(403);
      expect(noToken.body.error.code).toBe('QUEUE_TOKEN_REQUIRED');

      const waiting = await hold(third, 'Queue Three', c.queueToken);
      expect(waiting.status).toBe(403);
      expect(waiting.body.error).toEqual(
        expect.objectContaining({ code: 'QUEUE_NOT_ADMITTED', details: { position: 1 } }),
      );

      const stolen = await hold(third, 'Queue Three', a.queueToken);
      expect(stolen.body.error.code).toBe('QUEUE_TOKEN_REQUIRED');

      const admitted = await hold(first, 'Queue One', a.queueToken);
      expect(admitted.status).toBe(201);

      // Booking frees the slot, and the next shopper in line is admitted.
      expect((await t.checkout(first, admitted.body.id)).body.status).toBe('CONFIRMED');
      expect(await room.advance(await event())).toBe(1);
      expect((await status(third)).body.status).toBe('ADMITTED');
      expect((await hold(third, 'Queue Three', c.queueToken)).status).toBe(201);

      // An admission that is not used in time lapses, and the shopper must rejoin.
      t.clock.advanceSeconds(301);
      const lapsed = await hold(second, 'Queue Two', b.queueToken);
      expect(lapsed.body.error.code).toBe('QUEUE_ADMISSION_EXPIRED');
      const rejoined = (await join(second)).body;
      expect(rejoined.status).toBe('ADMITTED');

      const stats = await t.request('GET', `/admin/events/${t.catalog.event.id}/waiting-room`, {
        token: admin.token,
      });
      expect(stats.body.entries).toEqual(expect.objectContaining({ COMPLETED: 1 }));
    });
  });
});
