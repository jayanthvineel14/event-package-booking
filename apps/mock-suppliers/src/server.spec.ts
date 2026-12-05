import type { AddressInfo } from 'node:net';
import { scheduledFlight } from './airline.js';
import { createMockSuppliers, type MockSuppliers } from './server.js';

describe('mock suppliers', () => {
  let mocks: MockSuppliers;
  let base: string;
  let now = new Date('2027-06-01T12:00:00Z');

  const call = async (method: string, path: string, body?: unknown, key?: string) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(key ? { 'idempotency-key': key } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as any };
  };

  const holdBody = (passengers = 2, fareClass = 'J') => ({
    reference: 'hold-1',
    segments: [
      { flightId: 'MA240-20271117', fareClass },
      { flightId: 'MA241-20271121', fareClass },
    ],
    passengers: Array.from({ length: passengers }, (_, i) => ({
      firstName: 'Pat',
      lastName: `Doe${i}`,
      dateOfBirth: '1980-01-01',
    })),
  });

  beforeAll(async () => {
    mocks = createMockSuppliers({ now: () => now, holdTtlSeconds: 900 });
    await new Promise<void>((resolve) => mocks.server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(mocks.server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => mocks.server.close(resolve));
  });

  beforeEach(async () => {
    now = new Date('2027-06-01T12:00:00Z');
    await call('POST', '/__control/reset');
  });

  describe('airline', () => {
    it('derives flights from their ids using each airport’s local time', () => {
      // 07:00 in Toronto (UTC-5) is 12:00 UTC; the flight takes five hours.
      expect(scheduledFlight('MA240-20271117')).toEqual(
        expect.objectContaining({
          flightNumber: 'MA240',
          departAt: new Date('2027-11-17T12:00:00Z'),
          arriveAt: new Date('2027-11-17T17:00:00Z'),
        }),
      );
      expect(scheduledFlight('MA240-20271332')).toBeNull();
      expect(scheduledFlight('MA999-20271117')).toBeNull();
    });

    it('searches three flights a day in each direction', async () => {
      const outbound = await call(
        'GET',
        '/airline/flights?origin=YYZ&destination=LAS&date=2027-11-17&passengers=2',
      );
      expect(outbound.body.map((f: { flightNumber: string }) => f.flightNumber)).toEqual([
        'MA240',
        'MA242',
        'MA244',
      ]);
      expect(outbound.body[0]).toEqual(
        expect.objectContaining({ originCountry: 'CA', destinationCountry: 'US' }),
      );
      const back = await call(
        'GET',
        '/airline/flights?origin=LAS&destination=YYZ&date=2027-11-21&passengers=2',
      );
      expect(back.body.map((f: { flightNumber: string }) => f.flightNumber)).toEqual([
        'MA241',
        'MA243',
        'MA245',
      ]);
      expect(
        (
          await call(
            'GET',
            '/airline/flights?origin=YYZ&destination=LAX&date=2027-11-17&passengers=1',
          )
        ).body,
      ).toEqual([]);
      expect(
        (
          await call(
            'GET',
            '/airline/flights?origin=YYZ&destination=LAS&date=2027-02-30&passengers=1',
          )
        ).status,
      ).toBe(400);
    });

    it('holds seats, then tickets or releases them', async () => {
      const seats = async () =>
        (await call('GET', '/airline/flights/MA240-20271117')).body.fares.find(
          (f: { fareClass: string }) => f.fareClass === 'J',
        ).seatsAvailable;
      expect(await seats()).toBe(8);
      const hold = await call('POST', '/airline/holds', holdBody(), 'k-hold');
      expect(hold.status).toBe(201);
      expect(hold.body.totalCents).toBe(2 * 2 * 111_700);
      expect(await seats()).toBe(6);

      const ticket = await call(
        'POST',
        `/airline/holds/${hold.body.token}/confirm`,
        {},
        'k-confirm',
      );
      expect(ticket.body.recordLocator).toMatch(/^[0-9A-F]{6}$/);
      expect(await seats()).toBe(6);
      const cancelled = await call(
        'POST',
        `/airline/holds/${hold.body.token}/cancel`,
        {},
        'k-cancel',
      );
      expect(cancelled.body.status).toBe('CANCELLED');
      expect(await seats()).toBe(8);
    });

    it('expires holds and refuses to ticket them', async () => {
      const hold = await call('POST', '/airline/holds', holdBody(), 'k-expire');
      now = new Date(now.getTime() + 901_000);
      const late = await call('POST', `/airline/holds/${hold.body.token}/confirm`, {}, 'k-late');
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe('HOLD_EXPIRED');
      expect((await call('GET', '/__control/stats')).body.airlineHolds.EXPIRED).toBe(1);
    });

    it('refuses holds beyond the seats left', async () => {
      const response = await call('POST', '/airline/holds', holdBody(9), 'k-big');
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('SOLD_OUT');
    });

    it('replays idempotent requests and rejects reused keys', async () => {
      const first = await call('POST', '/airline/holds', holdBody(), 'same-key');
      const again = await call('POST', '/airline/holds', holdBody(), 'same-key');
      expect(again.body.token).toBe(first.body.token);
      expect((await call('POST', '/airline/holds', holdBody(1), 'same-key')).status).toBe(422);
      expect((await call('POST', '/airline/holds', holdBody())).status).toBe(400);
    });
  });

  describe('payments', () => {
    const authorize = (paymentToken = 'tok_visa', key = 'auth-1') =>
      call(
        'POST',
        '/psp/authorizations',
        { amountCents: 50_000, currency: 'USD', paymentToken, reference: 'BK-1' },
        key,
      );

    it('authorizes, captures and refunds on void after capture', async () => {
      const auth = await authorize();
      expect(auth.status).toBe(201);
      const capture = await call(
        'POST',
        `/psp/authorizations/${auth.body.authorizationId}/capture`,
        { amountCents: 50_000 },
        'cap-1',
      );
      expect(capture.body.status).toBe('CAPTURED');
      const reversed = await call(
        'POST',
        `/psp/authorizations/${auth.body.authorizationId}/void`,
        {},
        'void-1',
      );
      expect(reversed.body.status).toBe('REFUNDED');
    });

    it('voids an uncaptured authorization and refuses to capture it afterwards', async () => {
      const auth = await authorize('tok_visa', 'auth-2');
      expect(
        (await call('POST', `/psp/authorizations/${auth.body.authorizationId}/void`, {}, 'void-2'))
          .body.status,
      ).toBe('VOIDED');
      const capture = await call(
        'POST',
        `/psp/authorizations/${auth.body.authorizationId}/capture`,
        { amountCents: 1 },
        'cap-2',
      );
      expect(capture.status).toBe(409);
    });

    it('declines the test decline token', async () => {
      const declined = await authorize('tok_declined', 'auth-3');
      expect(declined.status).toBe(402);
      expect(declined.body.error).toEqual(
        expect.objectContaining({ code: 'CARD_DECLINED', declineCode: 'insufficient_funds' }),
      );
    });
  });

  describe('fault injection', () => {
    it('fails before the operation by default, so nothing happens', async () => {
      await call('POST', '/__control/faults', {
        operation: 'psp.authorize',
        times: 1,
        status: 503,
      });
      expect(
        (
          await call(
            'POST',
            '/psp/authorizations',
            { amountCents: 1, currency: 'USD', paymentToken: 'tok_visa' },
            'f-1',
          )
        ).status,
      ).toBe(503);
      expect((await call('GET', '/__control/stats')).body.authorizations.AUTHORIZED).toBe(0);
      expect(
        (
          await call(
            'POST',
            '/psp/authorizations',
            { amountCents: 1, currency: 'USD', paymentToken: 'tok_visa' },
            'f-1',
          )
        ).status,
      ).toBe(201);
    });

    it('can lose the response after the operation succeeded', async () => {
      await call('POST', '/__control/faults', { operation: 'psp.authorize', phase: 'after' });
      const lost = await call(
        'POST',
        '/psp/authorizations',
        { amountCents: 1, currency: 'USD', paymentToken: 'tok_visa' },
        'f-2',
      );
      expect(lost.status).toBe(503);
      const retry = await call(
        'POST',
        '/psp/authorizations',
        { amountCents: 1, currency: 'USD', paymentToken: 'tok_visa' },
        'f-2',
      );
      expect(retry.status).toBe(201);
      expect((await call('GET', '/__control/stats')).body.authorizations.AUTHORIZED).toBe(1);
    });
  });

  describe('ticketing receiver', () => {
    it('acknowledges duplicate deliveries once', async () => {
      const deliver = () =>
        fetch(`${base}/ticketing/events`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-event-id': 'evt-1' },
          body: JSON.stringify({
            topic: 'tickets.issue_requested',
            aggregateId: 'b-1',
            payload: {},
          }),
        });
      expect((await deliver()).status).toBe(202);
      expect((await deliver()).status).toBe(202);
      expect((await call('GET', '/ticketing/events?aggregateId=b-1')).body).toHaveLength(1);
    });
  });
});
