#!/usr/bin/env node
// End-to-end smoke test of the booking flow against a running stack (Docker Compose or local).
// Uses only the public API plus the mock suppliers' fault-injection endpoints. Traveller names are
// unique per run; per-customer purchase limits allow a few runs before the stack needs a fresh seed.
//
//   API_URL=http://localhost:3000/api MOCK_URL=http://localhost:4010 node scripts/smoke.mjs
import { randomUUID } from 'node:crypto';

const API = process.env.API_URL ?? 'http://localhost:3000/api';
const MOCK = process.env.MOCK_URL ?? 'http://localhost:4010';
const OFFER_CODE = process.env.OFFER_CODE ?? 'NIGHTRACE-PARTNER';

let passed = 0;
// Travellers can only be booked once per event, so every run uses new surnames.
const RUN = randomUUID().replace(/[^a-f]/g, '').slice(0, 6).padEnd(6, 'x');
const surname = (name) => `${name}-${RUN}`;

function check(condition, message, detail) {
  if (!condition) {
    console.error(`FAIL  ${message}`);
    if (detail !== undefined) {
      console.error(JSON.stringify(detail, null, 2));
    }
    process.exit(1);
  }
  passed += 1;
  console.log(`ok    ${message}`);
}

async function call(method, path, { token, body, headers = {}, base = API } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      accept: 'application/json',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
}

const addDays = (date, days) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(description, probe, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) {
      return value;
    }
    await sleep(500);
  }
  check(false, description);
  return undefined;
}

async function login(email) {
  const response = await call('POST', '/auth/demo-login', { body: { email } });
  check(response.status === 200, `demo sign-in as ${email}`, response.body);
  return response.body.token;
}

async function pickFlights(token, detail, origin, outboundDate, returnDate, passengers, passDays) {
  const sessions = detail.sessions.filter((session) => passDays.includes(session.eventDay));
  const first = Math.min(...sessions.map((session) => Date.parse(session.startsAt)));
  const last = Math.max(...sessions.map((session) => Date.parse(session.endsAt)));
  const { flightArrivalBufferMinutes, flightDepartureBufferMinutes } = detail.rules;
  const search = (date, direction) =>
    call(
      'GET',
      `/flights/search?eventId=${detail.event.id}&origin=${origin}&date=${date}&direction=${direction}&passengers=${passengers}`,
      { token },
    );
  const outbound = await search(outboundDate, 'outbound');
  const inbound = await search(returnDate, 'return');
  check(outbound.status === 200 && inbound.status === 200, `flight search ${origin} <-> LAS`);
  const out = outbound.body.find(
    (flight) => Date.parse(flight.arriveAt) <= first - flightArrivalBufferMinutes * 60_000,
  );
  const back = inbound.body.find(
    (flight) => Date.parse(flight.departAt) >= last + flightDepartureBufferMinutes * 60_000,
  );
  check(Boolean(out && back), `found flights that fit the sessions from ${origin}`);
  return { outboundFlightId: out.id, returnFlightId: back.id, fareClass: 'Y' };
}

async function inventoryRow(adminToken, eventId, sku) {
  const response = await call('GET', `/admin/events/${eventId}/inventory`, { token: adminToken });
  return response.body.rows.find((row) => row.sku === sku);
}

const traveller = (firstName, lastName, dateOfBirth, passportExpiry) => ({
  firstName,
  lastName: surname(lastName),
  dateOfBirth,
  ...(passportExpiry
    ? {
        document: {
          type: 'PASSPORT',
          number: `P${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`,
          issuingCountry: 'CA',
          expiresOn: passportExpiry,
        },
      }
    : {}),
});

async function main() {
  const health = await call('GET', '/health');
  check(health.status === 200 && health.body.database === 'up', 'API and database are healthy');
  check((await call('GET', '/health', { base: MOCK })).status === 200, 'mock suppliers are healthy');
  await call('POST', '/__control/reset', { base: MOCK });

  const events = await call('GET', '/events');
  check(events.status === 200 && events.body.length > 0, 'events are listed');
  const eventId = events.body[0].id;
  const detail = (await call('GET', `/events/${eventId}`)).body;
  const { firstDay, raceDay } = detail.event;
  const product = (suffix) => detail.passProducts.find((p) => p.id.endsWith(suffix));
  const addOn = (suffix) => detail.addOns.find((a) => a.id.endsWith(suffix));
  const room = (suffix) => detail.roomTypes.find((r) => r.id.endsWith(suffix));
  const adminToken = await login('ops.admin@example.com');

  // 1. Full package for a Gold loyalty member during the loyalty pre-sale, flying from Toronto.
  const avery = await login('avery.gold@example.com');
  const premium = product(':premium-3day');
  const passport = addDays(raceDay, 5 * 365);
  const flight = await pickFlights(avery, detail, 'YYZ', addDays(firstDay, -1), addDays(raceDay, 1), 2, premium.validDays);
  const fullPackage = {
    eventId,
    passes: { productId: premium.id, quantity: 2 },
    hotel: { roomTypeId: room(':two-queen').id, checkIn: addDays(firstDay, -1), checkOut: addDays(raceDay, 1), rooms: 1 },
    flight,
    addOns: [
      { addOnId: addOn(':spa').id, quantity: 2 },
      { addOnId: addOn(':dining-credit').id, quantity: 1 },
    ],
    travellers: [
      traveller('Avery', 'Gold', '1988-04-12', passport),
      traveller('Riley', 'Gold', '1990-09-30', passport),
    ],
  };
  const quote = await call('POST', '/quotes', { token: avery, body: fullPackage });
  check(quote.status === 200 && quote.body.valid === true, 'quote for the full package is valid', quote.body);
  check(quote.body.price.discountCents > 0 && quote.body.price.taxesCents > 0, 'quote includes bundle discount and room tax');

  const before = await inventoryRow(adminToken, eventId, `PASS:${premium.id}`);
  const holdKey = randomUUID();
  const hold = await call('POST', '/holds', { token: avery, body: fullPackage, headers: { 'idempotency-key': holdKey } });
  check(hold.status === 201 && hold.body.status === 'ACTIVE', 'hold created with a TTL and price lock', hold.body);
  check(Date.parse(hold.body.expiresAt) > Date.parse(hold.body.serverTime), 'hold expiry is in the future');
  const replay = await call('POST', '/holds', { token: avery, body: fullPackage, headers: { 'idempotency-key': holdKey } });
  check(
    replay.status === 201 && replay.body.id === hold.body.id && replay.headers.get('idempotent-replayed') === 'true',
    'retrying hold creation with the same Idempotency-Key replays the same hold',
  );
  const held = await inventoryRow(adminToken, eventId, `PASS:${premium.id}`);
  check(held.held === before.held + 2, 'exactly two passes are held');

  const bookingKey = randomUUID();
  const booking = await call('POST', '/bookings', {
    token: avery,
    body: { holdId: hold.body.id, paymentToken: 'tok_visa' },
    headers: { 'idempotency-key': bookingKey },
  });
  check(booking.status === 201 && booking.body.status === 'CONFIRMED', 'booking confirmed', booking.body);
  check(booking.body.amountCents === hold.body.price.totalCents, 'charged the locked hold price');
  check(Boolean(booking.body.flightRecordLocator), 'airline record locator returned');
  const bookingReplay = await call('POST', '/bookings', {
    token: avery,
    body: { holdId: hold.body.id, paymentToken: 'tok_visa' },
    headers: { 'idempotency-key': bookingKey },
  });
  check(bookingReplay.body.id === booking.body.id, 'retrying payment replays the same booking');
  const sold = await inventoryRow(adminToken, eventId, `PASS:${premium.id}`);
  check(sold.sold === before.sold + 2 && sold.held === before.held, 'held passes moved to sold');
  await waitFor('ticket issuance event delivered through the outbox', async () => {
    const delivered = await call('GET', `/ticketing/events?topic=tickets.issue_requested&aggregateId=${booking.body.id}`, { base: MOCK });
    return delivered.body.length === 1;
  });
  check(true, 'ticket issuance event delivered through the outbox');

  // 2. Rule violations come back with reason codes.
  const club = product(':club-3day');
  const underage = await call('POST', '/quotes', {
    token: avery,
    body: {
      eventId,
      passes: { productId: club.id, quantity: 1 },
      travellers: [traveller('Jamie', 'Young', addDays(firstDay, -19 * 365), null)],
    },
  });
  check(
    underage.body.valid === false && underage.body.violations.some((v) => v.code === 'AGE_RESTRICTED'),
    'Hospitality Club rejects a guest under 21 with AGE_RESTRICTED',
  );

  // 3. Airline failure after payment authorization is compensated.
  const sam = await login('sam.guest@example.com');
  const gaRace = product(':ga-race');
  const samFlight = await pickFlights(sam, detail, 'LAX', raceDay, addDays(raceDay, 1), 1, gaRace.validDays);
  const gaBefore = await inventoryRow(adminToken, eventId, `PASS:${gaRace.id}`);
  const samHold = await call('POST', '/holds', {
    token: sam,
    body: {
      eventId,
      offerCode: OFFER_CODE,
      passes: { productId: gaRace.id, quantity: 1 },
      flight: samFlight,
      travellers: [traveller('Sam', 'Guest', '1992-02-29', null)],
    },
    headers: { 'idempotency-key': randomUUID() },
  });
  check(samHold.status === 201, 'partner offer code unlocks the pre-sale', samHold.body);
  await call('POST', '/__control/faults', { base: MOCK, body: { operation: 'airline.confirm', times: 5, status: 503 } });
  const failed = await call('POST', '/bookings', {
    token: sam,
    body: { holdId: samHold.body.id, paymentToken: 'tok_visa' },
    headers: { 'idempotency-key': randomUUID() },
  });
  await call('DELETE', '/__control/faults', { base: MOCK });
  check(
    failed.body.status === 'FAILED' && failed.body.failure.code === 'FLIGHT_CONFIRMATION_FAILED',
    'airline outage fails the booking with FLIGHT_CONFIRMATION_FAILED',
    failed.body,
  );
  const stats = (await call('GET', '/__control/stats', { base: MOCK })).body;
  check(stats.authorizations.VOIDED >= 1, 'payment authorization was voided');
  check(stats.airlineHolds.RELEASED >= 1, 'airline seat hold was released');
  const gaAfter = await inventoryRow(adminToken, eventId, `PASS:${gaRace.id}`);
  check(gaAfter.held === gaBefore.held && gaAfter.sold === gaBefore.sold, 'pass inventory restored after compensation');

  // 4. A declined card keeps the hold so the customer can retry with another card.
  const jordan = await login('jordan.silver@example.com');
  const jordanHold = await call('POST', '/holds', {
    token: jordan,
    body: {
      eventId,
      offerCode: OFFER_CODE,
      passes: { productId: gaRace.id, quantity: 1 },
      travellers: [traveller('Jordan', 'Silver', '1985-07-01', null)],
    },
    headers: { 'idempotency-key': randomUUID() },
  });
  check(jordanHold.status === 201, 'second customer holds a pass');
  const declined = await call('POST', '/bookings', {
    token: jordan,
    body: { holdId: jordanHold.body.id, paymentToken: 'tok_declined' },
    headers: { 'idempotency-key': randomUUID() },
  });
  check(declined.body.status === 'FAILED' && declined.body.failure.code === 'PAYMENT_DECLINED', 'declined card reported as PAYMENT_DECLINED');
  const stillHeld = await call('GET', `/holds/${jordanHold.body.id}`, { token: jordan });
  check(stillHeld.body.status === 'ACTIVE', 'hold stays active after a decline');
  const retried = await call('POST', '/bookings', {
    token: jordan,
    body: { holdId: jordanHold.body.id, paymentToken: 'tok_mastercard' },
    headers: { 'idempotency-key': randomUUID() },
  });
  check(retried.body.status === 'CONFIRMED', 'retry with another card is confirmed');

  console.log(`\nSmoke test passed: ${passed} checks.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
