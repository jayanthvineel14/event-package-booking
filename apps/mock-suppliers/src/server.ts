import { createServer, type Server } from 'node:http';
import { Airline } from './airline.js';
import { FAULT_OPERATIONS, Faults, IdempotencyStore, type FaultOperation } from './harness.js';
import { asRecord, HttpError, json, Router } from './http.js';
import { PaymentProvider } from './psp.js';
import { TicketingReceiver } from './ticketing.js';

export interface MockOptions {
  now?: () => Date;
  holdTtlSeconds?: number;
  /** Enables /__control endpoints (fault injection, reset). */
  controlEnabled?: boolean;
}

export interface MockSuppliers {
  server: Server;
  airline: Airline;
  payments: PaymentProvider;
  ticketing: TicketingReceiver;
  faults: Faults;
}

export function createMockSuppliers(options: MockOptions = {}): MockSuppliers {
  const now = options.now ?? (() => new Date());
  const faults = new Faults();
  const idempotency = new IdempotencyStore();
  const airline = new Airline(faults, idempotency, now, options.holdTtlSeconds ?? 900);
  const payments = new PaymentProvider(faults, idempotency);
  const ticketing = new TicketingReceiver(faults, now);

  const router = new Router()
    .on('GET', '/health', () => json(200, { status: 'ok' }))
    .on('GET', '/airline/airports', () => airline.airports())
    .on('GET', '/airline/flights', (request) => airline.search(request))
    .on('GET', '/airline/flights/:flightId', (request) => airline.getFlight(request))
    .on('POST', '/airline/holds', (request) => airline.createHold(request))
    .on('POST', '/airline/holds/:token/confirm', (request) => airline.confirm(request))
    .on('POST', '/airline/holds/:token/cancel', (request) => airline.cancel(request))
    .on('POST', '/psp/authorizations', (request) => payments.authorize(request))
    .on('POST', '/psp/authorizations/:authorizationId/capture', (request) =>
      payments.capture(request),
    )
    .on('POST', '/psp/authorizations/:authorizationId/void', (request) => payments.void(request))
    .on('POST', '/ticketing/events', (request) => ticketing.receive(request))
    .on('GET', '/ticketing/events', (request) => ticketing.list(request));

  if (options.controlEnabled ?? true) {
    router
      .on('POST', '/__control/faults', (request) => {
        const body = asRecord(request.body);
        const operation = body['operation'];
        if (!FAULT_OPERATIONS.includes(operation as FaultOperation)) {
          throw new HttpError(
            400,
            'INVALID_FAULT',
            `operation must be one of ${FAULT_OPERATIONS.join(', ')}`,
          );
        }
        faults.set({
          operation: operation as FaultOperation,
          times: typeof body['times'] === 'number' ? body['times'] : 1,
          mode: body['mode'] === 'delay' ? 'delay' : 'error',
          status: typeof body['status'] === 'number' ? body['status'] : 503,
          phase: body['phase'] === 'after' ? 'after' : 'before',
          delayMs: typeof body['delayMs'] === 'number' ? body['delayMs'] : 0,
        });
        return json(200, faults.list());
      })
      .on('DELETE', '/__control/faults', () => {
        faults.clear();
        return json(200, []);
      })
      .on('GET', '/__control/stats', () =>
        json(200, {
          airlineHolds: airline.stats(),
          authorizations: payments.stats(),
          ticketingEvents: ticketing.count(),
        }),
      )
      .on('POST', '/__control/reset', () => {
        faults.clear();
        idempotency.clear();
        airline.reset();
        payments.reset();
        ticketing.reset();
        return json(200, { reset: true });
      });
  }

  const server = createServer((request, response) => {
    void router.handle(request, response);
  });
  return { server, airline, payments, ticketing, faults };
}
