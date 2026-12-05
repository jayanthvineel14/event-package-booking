import { Injectable, Logger } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import type { OutboxRecord } from './outbox.repository.js';

/** Where outbox events go. Throwing marks the event for retry with backoff. */
export abstract class EventPublisher {
  abstract publish(record: OutboxRecord): Promise<void>;
}

/**
 * Delivers events as JSON webhooks (in Docker Compose, to the mock ticketing service). Without a
 * URL configured, events are logged so local runs still show the flow.
 */
@Injectable()
export class WebhookEventPublisher extends EventPublisher {
  private readonly logger = new Logger(WebhookEventPublisher.name);

  constructor(private readonly config: AppConfig) {
    super();
  }

  async publish(record: OutboxRecord): Promise<void> {
    const url = this.config.outboxWebhookUrl;
    if (!url) {
      this.logger.log(`[${record.topic}] ${record.aggregateId}`);
      return;
    }
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-event-id': record.eventId,
        'x-event-topic': record.topic,
      },
      body: JSON.stringify({
        eventId: record.eventId,
        topic: record.topic,
        aggregateId: record.aggregateId,
        occurredAt: record.occurredAt.toISOString(),
        payload: record.payload,
      }),
      signal: AbortSignal.timeout(this.config.supplierTimeoutMs),
    });
    if (!response.ok) {
      throw new Error(`Webhook responded ${response.status}`);
    }
  }
}
