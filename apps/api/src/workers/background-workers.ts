import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import { BookingsService } from '../bookings/bookings.service.js';
import { CatalogRepository } from '../catalog/catalog.repository.js';
import { Clock } from '../common/clock.js';
import { addSeconds } from '../common/dates.js';
import { HoldsService } from '../holds/holds.service.js';
import { IdempotencyRepository } from '../idempotency/idempotency.repository.js';
import { OutboxPublisherService } from '../outbox/outbox-publisher.service.js';
import { RateLimiter } from '../traffic/rate-limiter.js';
import { WaitingRoomService } from '../traffic/waiting-room.service.js';

/**
 * Periodic jobs. Each is safe to run on every replica at once (SKIP LOCKED, advisory locks or
 * conditional updates), so no leader election is needed. A job never overlaps itself.
 */
@Injectable()
export class BackgroundWorkers implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BackgroundWorkers.name);
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly inFlight = new Map<string, Promise<void>>();

  constructor(
    private readonly config: AppConfig,
    private readonly holds: HoldsService,
    private readonly outbox: OutboxPublisherService,
    private readonly bookings: BookingsService,
    private readonly waitingRoom: WaitingRoomService,
    private readonly catalog: CatalogRepository,
    private readonly idempotency: IdempotencyRepository,
    private readonly rateLimiter: RateLimiter,
    private readonly clock: Clock,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.workersEnabled) {
      return;
    }
    this.every('hold-sweeper', 5_000, async () => {
      await this.holds.expireDue();
    });
    this.every('outbox-publisher', 2_000, async () => {
      await this.outbox.publishDue();
    });
    this.every('saga-recovery', 15_000, async () => {
      await this.bookings.recoverStale();
    });
    this.every('waiting-room', 2_000, async () => {
      for (const event of await this.catalog.listEvents()) {
        if (event.waitingRoomEnabled) {
          await this.waitingRoom.advance(event);
        }
      }
    });
    this.every('housekeeping', 600_000, async () => {
      const now = this.clock.now();
      await this.idempotency.prune(addSeconds(now, -24 * 3_600));
      await this.rateLimiter.prune(addSeconds(now, -3_600));
    });
  }

  async onModuleDestroy(): Promise<void> {
    for (const timer of this.timers) {
      clearInterval(timer);
    }
    await Promise.allSettled(this.inFlight.values());
  }

  private every(name: string, intervalMs: number, job: () => Promise<void>): void {
    const timer = setInterval(() => {
      if (this.inFlight.has(name)) {
        return;
      }
      const run = job()
        .catch((error: unknown) => {
          this.logger.error(
            `${name} failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        })
        .finally(() => this.inFlight.delete(name));
      this.inFlight.set(name, run);
    }, intervalMs);
    timer.unref();
    this.timers.push(timer);
  }
}
