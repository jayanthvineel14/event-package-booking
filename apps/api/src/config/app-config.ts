import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((value) => value === 'true' || value === '1');

const int = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  z.coerce.number().int().min(min).max(max);

const envSchema = z.object({
  PORT: int(1, 65_535).default(3000),
  DATABASE_URL: z.string().min(1),
  DATABASE_POOL_MAX: int(1, 200).default(20),
  TOKEN_SECRET: z.string().min(32, 'TOKEN_SECRET must be at least 32 characters'),
  MARKETING_PSEUDONYM_KEY: z
    .string()
    .min(32, 'MARKETING_PSEUDONYM_KEY must be at least 32 characters'),
  SUPPLIER_BASE_URL: z.url(),
  PSP_BASE_URL: z.url(),
  SUPPLIER_TIMEOUT_MS: int(100, 60_000).default(5_000),
  OUTBOX_WEBHOOK_URL: z.url().optional(),
  CORS_ORIGIN: z.string().optional(),

  HOLD_TTL_SECONDS: int(60, 3_600).default(600),
  BOOKING_LEASE_SECONDS: int(5, 600).default(60),
  ADULT_AGE: int(16, 21).default(18),
  FLIGHT_ARRIVAL_BUFFER_MINUTES: int(0, 1_440).default(120),
  FLIGHT_DEPARTURE_BUFFER_MINUTES: int(0, 1_440).default(60),
  TRAVEL_DOCUMENT_VALIDITY_MONTHS: int(0, 24).default(6),

  RESORT_FEE_CENTS: int(0).default(4_500),
  ROOM_TAX_BPS: int(0, 10_000).default(1_200),
  BUNDLE_PASS_HOTEL_BPS: int(0, 10_000).default(500),
  BUNDLE_PASS_HOTEL_FLIGHT_BPS: int(0, 10_000).default(800),

  RATE_LIMIT_DEFAULT_CAPACITY: int(1).default(30),
  RATE_LIMIT_DEFAULT_REFILL_PER_MINUTE: int(1).default(60),
  RATE_LIMIT_WRITE_CAPACITY: int(1).default(5),
  RATE_LIMIT_WRITE_REFILL_PER_MINUTE: int(1).default(10),

  WORKERS_ENABLED: bool.default(true),
  MIGRATE_ON_START: bool.default(true),
  SEED_DEMO_DATA: bool.default(false),
  DEMO_LOGIN_ENABLED: bool.default(true),
});

export interface RateLimitPolicy {
  capacity: number;
  refillPerMinute: number;
}

export interface PricingPolicy {
  resortFeeCentsPerRoomNight: number;
  roomTaxBps: number;
  bundlePassHotelBps: number;
  bundlePassHotelFlightBps: number;
}

export interface PackageRulePolicy {
  adultAge: number;
  flightArrivalBufferMinutes: number;
  flightDepartureBufferMinutes: number;
  travelDocumentValidityMonths: number;
}

/** Typed, validated configuration. Built once from the environment at startup. */
export class AppConfig {
  port!: number;
  databaseUrl!: string;
  databasePoolMax!: number;
  tokenSecret!: string;
  marketingPseudonymKey!: string;
  supplierBaseUrl!: string;
  pspBaseUrl!: string;
  supplierTimeoutMs!: number;
  outboxWebhookUrl?: string;
  corsOrigin?: string;
  holdTtlSeconds!: number;
  bookingLeaseSeconds!: number;
  rules!: PackageRulePolicy;
  pricing!: PricingPolicy;
  rateLimits!: { default: RateLimitPolicy; write: RateLimitPolicy };
  workersEnabled!: boolean;
  migrateOnStart!: boolean;
  seedDemoData!: boolean;
  demoLoginEnabled!: boolean;

  static fromEnv(env: Record<string, string | undefined>): AppConfig {
    const parsed = envSchema.safeParse(env);
    if (!parsed.success) {
      const problems = parsed.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ');
      throw new Error(`Invalid configuration: ${problems}`);
    }
    const e = parsed.data;
    return Object.assign(new AppConfig(), {
      port: e.PORT,
      databaseUrl: e.DATABASE_URL,
      databasePoolMax: e.DATABASE_POOL_MAX,
      tokenSecret: e.TOKEN_SECRET,
      marketingPseudonymKey: e.MARKETING_PSEUDONYM_KEY,
      supplierBaseUrl: e.SUPPLIER_BASE_URL,
      pspBaseUrl: e.PSP_BASE_URL,
      supplierTimeoutMs: e.SUPPLIER_TIMEOUT_MS,
      outboxWebhookUrl: e.OUTBOX_WEBHOOK_URL,
      corsOrigin: e.CORS_ORIGIN,
      holdTtlSeconds: e.HOLD_TTL_SECONDS,
      bookingLeaseSeconds: e.BOOKING_LEASE_SECONDS,
      rules: {
        adultAge: e.ADULT_AGE,
        flightArrivalBufferMinutes: e.FLIGHT_ARRIVAL_BUFFER_MINUTES,
        flightDepartureBufferMinutes: e.FLIGHT_DEPARTURE_BUFFER_MINUTES,
        travelDocumentValidityMonths: e.TRAVEL_DOCUMENT_VALIDITY_MONTHS,
      },
      pricing: {
        resortFeeCentsPerRoomNight: e.RESORT_FEE_CENTS,
        roomTaxBps: e.ROOM_TAX_BPS,
        bundlePassHotelBps: e.BUNDLE_PASS_HOTEL_BPS,
        bundlePassHotelFlightBps: e.BUNDLE_PASS_HOTEL_FLIGHT_BPS,
      },
      rateLimits: {
        default: {
          capacity: e.RATE_LIMIT_DEFAULT_CAPACITY,
          refillPerMinute: e.RATE_LIMIT_DEFAULT_REFILL_PER_MINUTE,
        },
        write: {
          capacity: e.RATE_LIMIT_WRITE_CAPACITY,
          refillPerMinute: e.RATE_LIMIT_WRITE_REFILL_PER_MINUTE,
        },
      },
      workersEnabled: e.WORKERS_ENABLED,
      migrateOnStart: e.MIGRATE_ON_START,
      seedDemoData: e.SEED_DEMO_DATA,
      demoLoginEnabled: e.DEMO_LOGIN_ENABLED,
    } satisfies Omit<AppConfig, never>);
  }
}
