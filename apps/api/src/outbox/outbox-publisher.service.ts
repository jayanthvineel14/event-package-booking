import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../common/clock.js';
import { addSeconds } from '../common/dates.js';
import { Database } from '../database/database.js';
import { EventPublisher } from './event-publisher.js';
import { OutboxRepository } from './outbox.repository.js';

const MAX_BACKOFF_SECONDS = 300;

export function retryDelaySeconds(attempts: number): number {
  return Math.min(MAX_BACKOFF_SECONDS, 2 ** Math.min(attempts, 10));
}

/** Drains the outbox. Rows are locked with SKIP LOCKED, so several replicas can run this safely. */
@Injectable()
export class OutboxPublisherService {
  private readonly logger = new Logger(OutboxPublisherService.name);

  constructor(
    private readonly db: Database,
    private readonly outbox: OutboxRepository,
    private readonly publisher: EventPublisher,
    private readonly clock: Clock,
  ) {}

  async publishDue(limit = 50): Promise<{ published: number; failed: number }> {
    return this.db.transaction(async (client) => {
      const now = this.clock.now();
      const due = await this.outbox.claimDue(client, now, limit);
      let published = 0;
      let failed = 0;
      for (const record of due) {
        try {
          await this.publisher.publish(record);
          await this.outbox.markPublished(client, record.id, now);
          published += 1;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          await this.outbox.markFailed(
            client,
            record.id,
            addSeconds(now, retryDelaySeconds(record.attempts)),
            message,
          );
          this.logger.warn(`Outbox event ${record.id} (${record.topic}) failed: ${message}`);
          failed += 1;
        }
      }
      return { published, failed };
    });
  }
}
