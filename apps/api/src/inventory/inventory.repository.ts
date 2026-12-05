import { Injectable } from '@nestjs/common';
import type { Queryable } from '../database/database.js';

export interface StockChange {
  sku: string;
  quantity: number;
}

export class SoldOutError extends Error {
  constructor(readonly sku: string) {
    super(`Not enough stock left for ${sku}`);
    this.name = 'SoldOutError';
  }
}

/** Raised when a release or commit does not match what was held: a bug, never a user error. */
export class InventoryInvariantError extends Error {
  constructor(operation: string, sku: string) {
    super(`Inventory ${operation} for ${sku} does not match recorded stock`);
    this.name = 'InventoryInvariantError';
  }
}

/**
 * Merges duplicate SKUs and sorts by SKU. Every multi-row operation locks rows in this order,
 * so two transactions reserving overlapping SKUs cannot deadlock.
 */
export function normalizeChanges(changes: readonly StockChange[]): StockChange[] {
  const merged = new Map<string, number>();
  for (const change of changes) {
    if (!Number.isInteger(change.quantity) || change.quantity <= 0) {
      throw new RangeError(`Invalid quantity ${change.quantity} for ${change.sku}`);
    }
    merged.set(change.sku, (merged.get(change.sku) ?? 0) + change.quantity);
  }
  return [...merged.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([sku, quantity]) => ({ sku, quantity }));
}

/**
 * Stock movements. Each one is a single conditional UPDATE: the row lock taken by UPDATE plus
 * the WHERE guard make check-and-change atomic, so there is no read-then-write window. The
 * table's CHECK constraint (held + sold <= capacity) is a second line of defence.
 * Callers run these inside a transaction so a multi-SKU change is all-or-nothing.
 */
@Injectable()
export class InventoryRepository {
  async reserve(client: Queryable, changes: readonly StockChange[], now: Date): Promise<void> {
    for (const { sku, quantity } of normalizeChanges(changes)) {
      const { rowCount } = await client.query(
        `UPDATE inventory SET held = held + $2, updated_at = $3
          WHERE sku = $1 AND capacity - held - sold >= $2`,
        [sku, quantity, now],
      );
      if (rowCount !== 1) {
        throw new SoldOutError(sku);
      }
    }
  }

  async releaseHeld(client: Queryable, changes: readonly StockChange[], now: Date): Promise<void> {
    await this.apply(
      client,
      'release',
      changes,
      now,
      `UPDATE inventory SET held = held - $2, updated_at = $3 WHERE sku = $1 AND held >= $2`,
    );
  }

  async commitHeld(client: Queryable, changes: readonly StockChange[], now: Date): Promise<void> {
    await this.apply(
      client,
      'commit',
      changes,
      now,
      `UPDATE inventory SET held = held - $2, sold = sold + $2, updated_at = $3
        WHERE sku = $1 AND held >= $2`,
    );
  }

  async releaseSold(client: Queryable, changes: readonly StockChange[], now: Date): Promise<void> {
    await this.apply(
      client,
      'un-sell',
      changes,
      now,
      `UPDATE inventory SET sold = sold - $2, updated_at = $3 WHERE sku = $1 AND sold >= $2`,
    );
  }

  /** Changes capacity, refusing to go below what is already held or sold. */
  async setCapacity(client: Queryable, sku: string, capacity: number, now: Date): Promise<boolean> {
    const { rowCount } = await client.query(
      `UPDATE inventory SET capacity = $2, updated_at = $3 WHERE sku = $1 AND held + sold <= $2`,
      [sku, capacity, now],
    );
    return rowCount === 1;
  }

  private async apply(
    client: Queryable,
    operation: string,
    changes: readonly StockChange[],
    now: Date,
    sql: string,
  ): Promise<void> {
    for (const { sku, quantity } of normalizeChanges(changes)) {
      const { rowCount } = await client.query(sql, [sku, quantity, now]);
      if (rowCount !== 1) {
        throw new InventoryInvariantError(operation, sku);
      }
    }
  }
}
