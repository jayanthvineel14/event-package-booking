import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { AppModule, SAGA_OPTIONS } from '../../src/app.module.js';
import { ACCESS_TOKEN_TYPE } from '../../src/auth/auth.guard.js';
import { signToken } from '../../src/auth/signed-token.js';
import type { LoyaltyTier } from '../../src/catalog/catalog.types.js';
import { Clock } from '../../src/common/clock.js';
import { AppConfig } from '../../src/config/app-config.js';
import { configureApp } from '../../src/configure-app.js';
import { Database } from '../../src/database/database.js';
import { EventPublisher } from '../../src/outbox/event-publisher.js';
import type { PackageRequest } from '../../src/packages/package.types.js';
import { buildCatalog } from '../../src/seed/demo-catalog.js';
import { insertCatalog } from '../../src/seed/seed-catalog.js';
import { FlightSupplier, PaymentGateway } from '../../src/suppliers/supplier.types.js';
import {
  CollectingPublisher,
  FakeClock,
  FakeFlightSupplier,
  FakePaymentGateway,
  FLIGHTS,
} from './fakes.js';
import { createTestDatabase } from './test-database.js';

export const TEST_NOW = new Date('2027-06-01T12:00:00Z');
export const RACE_DAY = '2027-11-20';
const TOKEN_SECRET = 'integration-test-token-secret-0123456789';

export interface TestCustomer {
  id: string;
  email: string;
  token: string;
}

export interface ApiResponse<T = any> {
  status: number;
  body: T;
  headers: Headers;
}

export interface TestAppOptions {
  env?: Record<string, string>;
  /** Defaults to "general sale already open". */
  publicSaleOpensAt?: Date;
  capacities?: Record<string, number>;
}

/**
 * Boots the real AppModule against a fresh PostgreSQL database, with the clock, airline, PSP and
 * webhook replaced by in-memory fakes. Requests go over real HTTP.
 */
export async function startTestApp(options: TestAppOptions = {}) {
  const database = await createTestDatabase();
  const clock = new FakeClock(TEST_NOW);
  const supplier = new FakeFlightSupplier(clock);
  const payments = new FakePaymentGateway();
  const publisher = new CollectingPublisher();
  const config = AppConfig.fromEnv({
    DATABASE_URL: database.url,
    DATABASE_POOL_MAX: '20',
    TOKEN_SECRET,
    MARKETING_PSEUDONYM_KEY: 'integration-test-pseudonym-key-0123456789',
    SUPPLIER_BASE_URL: 'http://supplier.invalid/airline',
    PSP_BASE_URL: 'http://psp.invalid/psp',
    WORKERS_ENABLED: 'false',
    MIGRATE_ON_START: 'false',
    SEED_DEMO_DATA: 'false',
    RATE_LIMIT_DEFAULT_CAPACITY: '10000',
    RATE_LIMIT_WRITE_CAPACITY: '10000',
    ...options.env,
  });

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(AppConfig)
    .useValue(config)
    .overrideProvider(Clock)
    .useValue(clock)
    .overrideProvider(FlightSupplier)
    .useValue(supplier)
    .overrideProvider(PaymentGateway)
    .useValue(payments)
    .overrideProvider(EventPublisher)
    .useValue(publisher)
    .overrideProvider(SAGA_OPTIONS)
    .useValue({ backoffMs: [0] })
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    bodyParser: false,
    ...(process.env['TEST_LOGS'] === 'true' ? {} : { logger: false }),
  });
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  const baseUrl = `${(await app.getUrl()).replace('[::1]', '127.0.0.1')}/api`;
  const db = app.get(Database);

  const catalog = buildCatalog({
    now: TEST_NOW,
    raceDay: RACE_DAY,
    publicSaleOpensAt: options.publicSaleOpensAt ?? new Date(TEST_NOW.getTime() - 86_400_000),
    ...(options.capacities ? { capacities: options.capacities } : {}),
  });
  await db.transaction((client) => insertCatalog(client, catalog));

  async function request<T = any>(
    method: string,
    path: string,
    init: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<ApiResponse<T>> {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
        ...init.headers,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await response.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    return { status: response.status, body: body as T, headers: response.headers };
  }

  async function createCustomer(
    overrides: {
      loyaltyTier?: LoyaltyTier;
      role?: 'CUSTOMER' | 'ADMIN';
      optIn?: boolean;
      email?: string;
    } = {},
  ): Promise<TestCustomer> {
    const email = overrides.email ?? `${randomUUID()}@example.com`;
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO customers (email, full_name, loyalty_tier, role, marketing_opt_in, marketing_consent_at)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [
        email,
        'Test Customer',
        overrides.loyaltyTier ?? 'NONE',
        overrides.role ?? 'CUSTOMER',
        overrides.optIn ?? false,
        overrides.optIn ? clock.now() : null,
      ],
    );
    const id = rows[0]!.id;
    const token = signToken(
      {
        typ: ACCESS_TOKEN_TYPE,
        sub: id,
        exp: Math.floor(TEST_NOW.getTime() / 1000) + 365 * 86_400,
      },
      TOKEN_SECRET,
    );
    return { id, email, token };
  }

  async function createCustomers(count: number): Promise<TestCustomer[]> {
    const { rows } = await db.query<{ id: string; email: string }>(
      `INSERT INTO customers (email, full_name)
       SELECT 'fan' || n || '-' || substr(md5(random()::text), 1, 8) || '@example.com', 'Fan ' || n
         FROM generate_series(1, $1) AS n
       RETURNING id, email`,
      [count],
    );
    return rows.map((row) => ({
      ...row,
      token: signToken(
        {
          typ: ACCESS_TOKEN_TYPE,
          sub: row.id,
          exp: Math.floor(TEST_NOW.getTime() / 1000) + 365 * 86_400,
        },
        TOKEN_SECRET,
      ),
    }));
  }

  const id = (suffix: string) => `${catalog.event.id}:${suffix}`;

  /** A valid package: passes for `travellers`, optionally with hotel and flights. */
  function packageRequest(
    overrides: Partial<PackageRequest> & {
      travellerNames?: string[];
      withHotel?: boolean;
      withFlight?: boolean | 'international';
    } = {},
  ): PackageRequest {
    const {
      travellerNames = ['Alex Morgan'],
      withHotel = false,
      withFlight = false,
      ...rest
    } = overrides;
    const international = withFlight === 'international';
    const travellers = travellerNames.map((name, index) => {
      const [firstName = 'Test', lastName = `Traveller${index}`] = name.split(' ');
      return {
        firstName,
        lastName,
        dateOfBirth: '1985-03-14',
        ...(international
          ? {
              document: {
                type: 'PASSPORT' as const,
                number: `P${index}X12345`,
                issuingCountry: 'CA',
                expiresOn: '2032-01-01',
              },
            }
          : {}),
      };
    });
    return {
      eventId: catalog.event.id,
      passes: { productId: id('premium-3day'), quantity: travellers.length },
      ...(withHotel
        ? {
            hotel: {
              roomTypeId: id('two-queen'),
              checkIn: '2027-11-17',
              checkOut: '2027-11-21',
              rooms: 1,
            },
          }
        : {}),
      ...(withFlight
        ? {
            flight: {
              outboundFlightId: international ? FLIGHTS.internationalOut : FLIGHTS.domesticOut,
              returnFlightId: international ? FLIGHTS.internationalBack : FLIGHTS.domesticBack,
              fareClass: 'Y' as const,
            },
          }
        : {}),
      addOns: [],
      travellers,
      ...rest,
    };
  }

  async function createHold(customer: TestCustomer, body: PackageRequest, key = randomUUID()) {
    return request('POST', '/holds', {
      token: customer.token,
      body,
      headers: { 'idempotency-key': key },
    });
  }

  async function checkout(
    customer: TestCustomer,
    holdId: string,
    paymentToken = 'tok_visa',
    key = randomUUID(),
  ) {
    return request('POST', '/bookings', {
      token: customer.token,
      body: { holdId, paymentToken },
      headers: { 'idempotency-key': key },
    });
  }

  async function inventory(skuSuffix: string) {
    const { rows } = await db.query<{ capacity: number; held: number; sold: number }>(
      'SELECT capacity, held, sold FROM inventory WHERE sku = $1',
      [skuSuffix],
    );
    return rows[0]!;
  }

  return {
    app: app as INestApplication,
    databaseUrl: database.url,
    get: <T>(token: new (...args: never[]) => T) => app.get(token),
    db,
    clock,
    supplier,
    payments,
    publisher,
    catalog,
    id,
    request,
    createCustomer,
    createCustomers,
    packageRequest,
    createHold,
    checkout,
    inventory,
    async close() {
      await app.close();
      await database.drop();
    },
  };
}

export type TestApp = Awaited<ReturnType<typeof startTestApp>>;
