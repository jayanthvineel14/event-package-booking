import { Body, Controller, Get, Param, Patch, Put } from '@nestjs/common';
import { z } from 'zod';
import { AdminOnly } from '../auth/auth.decorators.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { Clock } from '../common/clock.js';
import { DomainError } from '../common/errors.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { Database } from '../database/database.js';
import { InventoryRepository } from '../inventory/inventory.repository.js';
import { WaitingRoomService } from '../traffic/waiting-room.service.js';

const capacitySchema = z.object({ capacity: z.number().int().min(0).max(1_000_000) }).strict();
const waitingRoomSchema = z
  .object({
    enabled: z.boolean(),
    capacity: z.number().int().min(1).max(100_000).optional(),
    admissionTtlSeconds: z.number().int().min(60).max(7_200).optional(),
  })
  .strict();

export interface InventoryRow {
  sku: string;
  kind: string;
  label: string;
  night: string | null;
  capacity: number;
  held: number;
  sold: number;
  available: number;
}

@AdminOnly()
@Controller('admin')
export class AdminController {
  constructor(
    private readonly db: Database,
    private readonly inventory: InventoryRepository,
    private readonly catalog: CatalogService,
    private readonly waitingRoom: WaitingRoomService,
    private readonly clock: Clock,
  ) {}

  @Get('events/:eventId/inventory')
  async eventInventory(@Param('eventId') eventId: string) {
    const event = await this.catalog.requireEvent(eventId);
    const { rows } = await this.db.query<InventoryRow>(
      `SELECT i.sku, i.kind, COALESCE(pp.name, rt.name, ao.name, i.ref_id) AS label, i.night,
              i.capacity, i.held, i.sold, i.capacity - i.held - i.sold AS available
         FROM inventory i
         LEFT JOIN pass_products pp ON i.kind = 'PASS' AND pp.id = i.ref_id
         LEFT JOIN room_types rt ON i.kind = 'ROOM_NIGHT' AND rt.id = i.ref_id
         LEFT JOIN add_ons ao ON i.kind = 'ADD_ON' AND ao.id = i.ref_id
        WHERE i.event_id = $1
        ORDER BY CASE i.kind WHEN 'PASS' THEN 0 WHEN 'ROOM_NIGHT' THEN 1 ELSE 2 END, label, i.night`,
      [event.id],
    );
    const { rows: holds } = await this.db.query<{ status: string; count: number }>(
      `SELECT status, count(*)::int AS count FROM holds WHERE event_id = $1 GROUP BY status`,
      [event.id],
    );
    return {
      event: { id: event.id, name: event.name, waitingRoomEnabled: event.waitingRoomEnabled },
      rows,
      holdsByStatus: Object.fromEntries(holds.map((row) => [row.status, row.count])),
    };
  }

  @Patch('inventory/:sku')
  async setCapacity(
    @Param('sku') sku: string,
    @Body(new ZodValidationPipe(capacitySchema)) body: z.output<typeof capacitySchema>,
  ) {
    const changed = await this.inventory.setCapacity(this.db, sku, body.capacity, this.clock.now());
    if (!changed) {
      const { rows } = await this.db.query<{ committed: number }>(
        'SELECT held + sold AS committed FROM inventory WHERE sku = $1',
        [sku],
      );
      if (!rows[0]) {
        throw new DomainError(404, 'NOT_FOUND', 'Inventory item not found.');
      }
      throw new DomainError(
        409,
        'CAPACITY_BELOW_COMMITTED',
        `Capacity cannot be lower than the ${rows[0].committed} units already held or sold.`,
      );
    }
    return { sku, capacity: body.capacity };
  }

  @Get('events/:eventId/waiting-room')
  async waitingRoomStatus(@Param('eventId') eventId: string) {
    const event = await this.catalog.requireEvent(eventId);
    return {
      enabled: event.waitingRoomEnabled,
      capacity: event.waitingRoomCapacity,
      admissionTtlSeconds: event.admissionTtlSeconds,
      entries: await this.waitingRoom.stats(event.id),
    };
  }

  @Put('events/:eventId/waiting-room')
  async configureWaitingRoom(
    @Param('eventId') eventId: string,
    @Body(new ZodValidationPipe(waitingRoomSchema)) body: z.output<typeof waitingRoomSchema>,
  ) {
    const event = await this.catalog.requireEvent(eventId);
    await this.db.query(
      `UPDATE events SET waiting_room_enabled = $2,
              waiting_room_capacity = COALESCE($3, waiting_room_capacity),
              admission_ttl_seconds = COALESCE($4, admission_ttl_seconds)
        WHERE id = $1`,
      [event.id, body.enabled, body.capacity ?? null, body.admissionTtlSeconds ?? null],
    );
    return this.waitingRoomStatus(event.id);
  }
}
