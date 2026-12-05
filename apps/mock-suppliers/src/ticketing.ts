import {
  asRecord,
  asString,
  HttpError,
  json,
  type MockRequest,
  type MockResponse,
} from './http.js';
import type { Faults } from './harness.js';

interface ReceivedEvent {
  eventId: string;
  topic: string;
  aggregateId: string;
  payload: unknown;
  receivedAt: string;
}

/** Stands in for the downstream ticketing and notification consumers of outbox events. */
export class TicketingReceiver {
  private readonly events = new Map<string, ReceivedEvent>();

  constructor(
    private readonly faults: Faults,
    private readonly now: () => Date,
  ) {}

  receive(request: MockRequest): Promise<MockResponse> {
    return this.faults.apply('ticketing.receive', () => {
      const body = asRecord(request.body);
      const eventId = request.headers['x-event-id'];
      if (typeof eventId !== 'string' || typeof body['topic'] !== 'string') {
        throw new HttpError(400, 'INVALID_EVENT', 'x-event-id header and topic are required');
      }
      // At-least-once delivery: duplicates are acknowledged and ignored.
      if (!this.events.has(eventId)) {
        this.events.set(eventId, {
          eventId,
          topic: body['topic'],
          aggregateId: asString(body['aggregateId']),
          payload: body['payload'],
          receivedAt: this.now().toISOString(),
        });
      }
      return Promise.resolve(json(202, { accepted: true }));
    });
  }

  list(request: MockRequest): MockResponse {
    const topic = request.query.get('topic');
    const aggregateId = request.query.get('aggregateId');
    return json(
      200,
      [...this.events.values()].filter(
        (event) =>
          (!topic || event.topic === topic) && (!aggregateId || event.aggregateId === aggregateId),
      ),
    );
  }

  count(): number {
    return this.events.size;
  }

  reset(): void {
    this.events.clear();
  }
}
