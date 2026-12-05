import pg from 'pg';
import { startTestApp, type TestApp } from '../support/test-app.js';

/**
 * Stock is protected by single-statement conditional updates and a CHECK constraint. These tests
 * hammer one row (and several rows) concurrently through the HTTP API and watch the row while
 * they do it.
 */
describe('inventory under concurrency', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startTestApp({
      capacities: {
        'las-vegas-night-race:ga-race': 100,
        'las-vegas-night-race:two-queen': 10,
      },
    });
  });

  afterAll(async () => {
    await t.close();
  });

  it('500 concurrent hold attempts on 100 passes: exactly 100 succeed and stock never goes negative', async () => {
    const sku = `PASS:${t.id('ga-race')}`;
    const customers = await t.createCustomers(500);

    // Watch the row from a separate connection for the whole run.
    const observer = new pg.Client({ connectionString: t.databaseUrl });
    await observer.connect();
    let watching = true;
    let samples = 0;
    let minAvailable = Number.POSITIVE_INFINITY;
    let maxCommitted = 0;
    const watcher = (async () => {
      while (watching) {
        const { rows } = await observer.query<{ capacity: number; held: number; sold: number }>(
          'SELECT capacity, held, sold FROM inventory WHERE sku = $1',
          [sku],
        );
        const row = rows[0]!;
        minAvailable = Math.min(minAvailable, row.capacity - row.held - row.sold);
        maxCommitted = Math.max(maxCommitted, row.held + row.sold);
        samples += 1;
      }
    })();

    const responses = await Promise.all(
      customers.map((customer, index) =>
        t.createHold(
          customer,
          t.packageRequest({
            passes: { productId: t.id('ga-race'), quantity: 1 },
            travellerNames: [`Fan Number${index}`],
          }),
        ),
      ),
    );
    watching = false;
    await watcher;
    await observer.end();

    const statuses = responses.reduce<Record<number, number>>((counts, response) => {
      counts[response.status] = (counts[response.status] ?? 0) + 1;
      return counts;
    }, {});
    expect(statuses).toEqual({ 201: 100, 409: 400 });
    expect(
      responses.filter((r) => r.status === 409).every((r) => r.body.error.code === 'SOLD_OUT'),
    ).toBe(true);

    expect(await t.inventory(sku)).toEqual({ capacity: 100, held: 100, sold: 0 });
    const { rows } = await t.db.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM holds WHERE status = 'ACTIVE'`,
    );
    expect(rows[0]?.count).toBe(100);
    expect(samples).toBeGreaterThan(0);
    expect(minAvailable).toBeGreaterThanOrEqual(0);
    expect(maxCommitted).toBeLessThanOrEqual(100);
    console.info(
      `500 concurrent holds on 100 passes: ${statuses[201]} created, ${statuses[409]} sold out; ` +
        `stock sampled ${samples} times, lowest availability ${minAvailable}, highest held+sold ${maxCommitted}`,
    );
  });

  it('concurrent multi-night stays never oversell a night and never deadlock', async () => {
    const customers = await t.createCustomers(60);
    const responses = await Promise.all(
      customers.map((customer, index) =>
        t.createHold(
          customer,
          t.packageRequest({
            passes: { productId: t.id('ga-3day'), quantity: 1 },
            travellerNames: [`Guest Stay${index}`],
            // Overlapping stays in different shapes; every one includes Thursday to Saturday.
            hotel: {
              roomTypeId: t.id('two-queen'),
              checkIn: index % 2 === 0 ? '2027-11-17' : '2027-11-18',
              checkOut: index % 3 === 0 ? '2027-11-22' : '2027-11-21',
              rooms: 1,
            },
          }),
        ),
      ),
    );
    const created = responses.filter((response) => response.status === 201);
    expect(created).toHaveLength(10);
    expect(
      responses.every(
        (response) => response.status === 201 || response.body.error.code === 'SOLD_OUT',
      ),
    ).toBe(true);

    const { rows } = await t.db.query<{ night: string; held: number; capacity: number }>(
      `SELECT night, held, capacity FROM inventory WHERE kind = 'ROOM_NIGHT' AND ref_id = $1 ORDER BY night`,
      [t.id('two-queen')],
    );
    for (const row of rows) {
      expect(row.held).toBeLessThanOrEqual(row.capacity);
    }
    expect(rows.find((row) => row.night === '2027-11-20')?.held).toBe(10);
  });

  it('parallel requests from one customer produce exactly one open hold', async () => {
    const [customer] = await t.createCustomers(1);
    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        t.createHold(customer!, t.packageRequest({ travellerNames: ['Solo Shopper'] })),
      ),
    );
    expect(responses.filter((response) => response.status === 201)).toHaveLength(1);
    const rejected = responses.filter((response) => response.status !== 201);
    expect(
      rejected.every((response) => ['ACTIVE_HOLD_EXISTS'].includes(response.body.error.code)),
    ).toBe(true);
  });
});
