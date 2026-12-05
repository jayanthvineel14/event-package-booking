import { Logger } from '@nestjs/common';
import type { Database } from '../database/database.js';
import { buildCatalog } from './demo-catalog.js';
import { insertCatalog } from './seed-catalog.js';

export const DEMO_ACCOUNTS = [
  {
    email: 'avery.gold@example.com',
    fullName: 'Avery Gold',
    loyaltyTier: 'GOLD',
    role: 'CUSTOMER',
    optIn: true,
  },
  {
    email: 'jordan.silver@example.com',
    fullName: 'Jordan Silver',
    loyaltyTier: 'SILVER',
    role: 'CUSTOMER',
    optIn: false,
  },
  {
    email: 'sam.guest@example.com',
    fullName: 'Sam Guest',
    loyaltyTier: 'NONE',
    role: 'CUSTOMER',
    optIn: true,
  },
  {
    email: 'ops.admin@example.com',
    fullName: 'Operations Admin',
    loyaltyTier: 'NONE',
    role: 'ADMIN',
    optIn: false,
  },
] as const;

/** Seeds the demo catalog and accounts once, on an empty database. */
export async function seedDemoData(db: Database, now: Date): Promise<boolean> {
  const logger = new Logger('DemoSeed');
  return db.transaction(async (client) => {
    // Serialise concurrent replicas; the second one finds the data already present.
    await client.query('SELECT pg_advisory_xact_lock(74210003)');
    const { rows } = await client.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM events',
    );
    if ((rows[0]?.count ?? 0) > 0) {
      return false;
    }
    const catalog = buildCatalog({ now });
    await insertCatalog(client, catalog);
    for (const account of DEMO_ACCOUNTS) {
      await client.query(
        `INSERT INTO customers (email, full_name, loyalty_tier, role, marketing_opt_in,
                                marketing_consent_at, is_demo_account)
         VALUES ($1, $2, $3, $4, $5, $6, true)`,
        [
          account.email,
          account.fullName,
          account.loyaltyTier,
          account.role,
          account.optIn,
          account.optIn ? now : null,
        ],
      );
    }
    logger.log(
      `Seeded ${catalog.event.name} (race night ${catalog.event.raceDay}) and demo accounts`,
    );
    return true;
  });
}
