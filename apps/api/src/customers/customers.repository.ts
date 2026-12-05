import { Injectable } from '@nestjs/common';
import type { LoyaltyTier } from '../catalog/catalog.types.js';
import { Database, type Queryable } from '../database/database.js';

export type CustomerRole = 'CUSTOMER' | 'ADMIN';

export interface Customer {
  id: string;
  email: string;
  fullName: string;
  loyaltyTier: LoyaltyTier;
  role: CustomerRole;
  marketingOptIn: boolean;
  marketingConsentAt: Date | null;
}

const COLUMNS = `id, email, full_name AS "fullName", loyalty_tier AS "loyaltyTier", role,
  marketing_opt_in AS "marketingOptIn", marketing_consent_at AS "marketingConsentAt"`;

@Injectable()
export class CustomersRepository {
  constructor(private readonly db: Database) {}

  async findById(id: string, q: Queryable = this.db): Promise<Customer | null> {
    const { rows } = await q.query<Customer>(`SELECT ${COLUMNS} FROM customers WHERE id = $1`, [
      id,
    ]);
    return rows[0] ?? null;
  }

  async findDemoAccount(email: string): Promise<Customer | null> {
    const { rows } = await this.db.query<Customer>(
      `SELECT ${COLUMNS} FROM customers WHERE email = lower($1) AND is_demo_account`,
      [email],
    );
    return rows[0] ?? null;
  }

  async demoAccounts(): Promise<Customer[]> {
    const { rows } = await this.db.query<Customer>(
      `SELECT ${COLUMNS} FROM customers WHERE is_demo_account ORDER BY role DESC, email`,
    );
    return rows;
  }

  /** Locks the customer row so concurrent requests from one customer are serialised. */
  async lock(q: Queryable, id: string): Promise<void> {
    await q.query('SELECT 1 FROM customers WHERE id = $1 FOR UPDATE', [id]);
  }

  /** Records an explicit consent decision and keeps an audit trail of every change. */
  async setMarketingConsent(
    id: string,
    optIn: boolean,
    source: string,
    now: Date,
  ): Promise<Customer | null> {
    return this.db.transaction(async (client) => {
      const { rows } = await client.query<Customer>(
        `UPDATE customers
            SET marketing_opt_in = $2,
                marketing_consent_at = CASE WHEN $2 THEN $3::timestamptz ELSE NULL END
          WHERE id = $1
        RETURNING ${COLUMNS}`,
        [id, optIn, now],
      );
      if (rows[0]) {
        await client.query(
          `INSERT INTO marketing_consent_log (customer_id, opted_in, source, recorded_at)
           VALUES ($1, $2, $3, $4)`,
          [id, optIn, source, now],
        );
      }
      return rows[0] ?? null;
    });
  }
}
