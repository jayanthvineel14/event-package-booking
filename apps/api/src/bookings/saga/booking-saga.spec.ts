import type { Clock } from '../../common/clock.js';
import {
  PaymentDeclinedError,
  SupplierRejectedError,
  SupplierUnavailableError,
} from '../../suppliers/supplier.types.js';
import {
  BookingSaga,
  ConcurrentTransitionError,
  type BookingParticipants,
  type BookingSagaStore,
} from './booking-saga.js';
import {
  assertTransition,
  type BookingPatch,
  type BookingRecord,
  type BookingStatus,
} from './booking-state.js';

const clock: Clock = { now: () => new Date('2027-06-01T12:00:00Z') };

function booking(overrides: Partial<BookingRecord> = {}): BookingRecord {
  const now = clock.now();
  return {
    id: 'b-1',
    reference: 'BK-TEST-0001',
    holdId: 'h-1',
    customerId: 'c-1',
    eventId: 'e-1',
    status: 'STARTED',
    hasFlight: true,
    amountCents: 100_000,
    currency: 'USD',
    paymentToken: 'tok_visa',
    paymentAuthorizationId: null,
    paymentCapturedAt: null,
    inventoryConfirmedAt: null,
    flightRecordLocator: null,
    failureCode: null,
    failureMessage: null,
    attempts: 0,
    lastError: null,
    leaseUntil: now,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    ...overrides,
  };
}

/** In-memory store that enforces the state machine like the real one. */
class MemoryStore implements BookingSagaStore {
  readonly history: BookingStatus[] = [];
  errors: string[] = [];
  conflictOn: BookingStatus | null = null;

  constructor(public current: BookingRecord) {
    this.history.push(current.status);
  }

  load(): Promise<BookingRecord> {
    return Promise.resolve({ ...this.current });
  }

  transition(from: BookingRecord, to: BookingStatus, patch: BookingPatch): Promise<BookingRecord> {
    if (from.status !== this.current.status || this.conflictOn === to) {
      return Promise.reject(new ConcurrentTransitionError(from.id));
    }
    assertTransition(from.status, to);
    const filtered = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    );
    this.current = { ...this.current, ...filtered, status: to };
    this.history.push(to);
    return Promise.resolve({ ...this.current });
  }

  recordError(_: string, message: string): Promise<void> {
    this.errors.push(message);
    return Promise.resolve();
  }
}

type Step = keyof BookingParticipants;

/** Records calls and fails the configured steps a given number of times. */
class FakeParticipants implements BookingParticipants {
  readonly calls: Step[] = [];
  private readonly failures = new Map<Step, { error: () => Error; times: number }>();

  failOn(step: Step, error: () => Error, times = Number.POSITIVE_INFINITY): this {
    this.failures.set(step, { error, times });
    return this;
  }

  private run<T>(step: Step, value: T): Promise<T> {
    this.calls.push(step);
    const failure = this.failures.get(step);
    if (failure && failure.times > 0) {
      failure.times -= 1;
      return Promise.reject(failure.error());
    }
    return Promise.resolve(value);
  }

  authorizePayment = () => this.run('authorizePayment', 'auth_1');
  confirmInventory = () => this.run('confirmInventory', undefined);
  confirmFlight = () => this.run('confirmFlight', 'ABC123');
  capturePayment = () => this.run('capturePayment', undefined);
  restoreHold = () => this.run('restoreHold', undefined);
  cancelFlight = () => this.run('cancelFlight', undefined);
  releaseInventory = () => this.run('releaseInventory', undefined);
  voidPayment = () => this.run('voidPayment', undefined);
}

const unavailable = () => new SupplierUnavailableError('timeout');

function setup(start: Partial<BookingRecord> = {}) {
  const store = new MemoryStore(booking(start));
  const participants = new FakeParticipants();
  const saga = new BookingSaga(store, participants, clock, { maxAttempts: 3, backoffMs: [0] });
  return { store, participants, saga };
}

describe('BookingSaga', () => {
  it('runs every forward step in order and confirms', async () => {
    const { store, participants, saga } = setup();
    const result = await saga.run('b-1');
    expect(result.status).toBe('CONFIRMED');
    expect(result.paymentAuthorizationId).toBe('auth_1');
    expect(result.flightRecordLocator).toBe('ABC123');
    expect(result.paymentCapturedAt).toEqual(clock.now());
    expect(participants.calls).toEqual([
      'authorizePayment',
      'confirmInventory',
      'confirmFlight',
      'capturePayment',
    ]);
    expect(store.history).toEqual([
      'STARTED',
      'PAYMENT_AUTHORIZED',
      'INVENTORY_CONFIRMED',
      'FLIGHT_CONFIRMED',
      'CONFIRMED',
    ]);
  });

  it('skips the airline when the package has no flight', async () => {
    const { store, participants, saga } = setup({ hasFlight: false });
    expect((await saga.run('b-1')).status).toBe('CONFIRMED');
    expect(participants.calls).not.toContain('confirmFlight');
    expect(store.history).toEqual([
      'STARTED',
      'PAYMENT_AUTHORIZED',
      'INVENTORY_CONFIRMED',
      'CONFIRMED',
    ]);
  });

  it('keeps the hold and compensates nothing when the card is declined', async () => {
    const { store, participants, saga } = setup();
    participants.failOn(
      'authorizePayment',
      () => new PaymentDeclinedError('insufficient_funds', 'declined'),
    );
    const result = await saga.run('b-1');
    expect(result.status).toBe('FAILED');
    expect(result.failureCode).toBe('PAYMENT_DECLINED');
    expect(participants.calls).toEqual(['authorizePayment', 'restoreHold']);
    expect(store.history).toEqual(['STARTED', 'FAILED']);
  });

  it('compensates in reverse order when the airline cannot confirm', async () => {
    const { store, participants, saga } = setup();
    participants.failOn(
      'confirmFlight',
      () => new SupplierRejectedError('HOLD_EXPIRED', 'expired'),
    );
    const result = await saga.run('b-1');
    expect(result.status).toBe('FAILED');
    expect(result.failureCode).toBe('FLIGHT_CONFIRMATION_FAILED');
    expect(participants.calls).toEqual([
      'authorizePayment',
      'confirmInventory',
      'confirmFlight',
      'cancelFlight',
      'releaseInventory',
      'voidPayment',
    ]);
    expect(store.history).toEqual([
      'STARTED',
      'PAYMENT_AUTHORIZED',
      'INVENTORY_CONFIRMED',
      'COMPENSATING',
      'FAILED',
    ]);
  });

  it('cancels the ticketed flight when capture fails', async () => {
    const { participants, saga } = setup();
    participants.failOn('capturePayment', () => new SupplierRejectedError('NOT_CAPTURABLE', 'no'));
    const result = await saga.run('b-1');
    expect(result.failureCode).toBe('PAYMENT_CAPTURE_FAILED');
    expect(result.flightRecordLocator).toBe('ABC123');
    expect(participants.calls.slice(-3)).toEqual([
      'cancelFlight',
      'releaseInventory',
      'voidPayment',
    ]);
  });

  it('retries a step whose outcome is unknown, then succeeds', async () => {
    const { participants, saga } = setup();
    participants.failOn('confirmFlight', unavailable, 2);
    expect((await saga.run('b-1')).status).toBe('CONFIRMED');
    expect(participants.calls.filter((call) => call === 'confirmFlight')).toHaveLength(3);
  });

  it('gives up after the attempt limit and compensates', async () => {
    const { participants, saga } = setup();
    participants.failOn('confirmFlight', unavailable);
    const result = await saga.run('b-1');
    expect(result.status).toBe('FAILED');
    expect(participants.calls.filter((call) => call === 'confirmFlight')).toHaveLength(3);
  });

  it('does not retry business rejections', async () => {
    const { participants, saga } = setup();
    participants.failOn('confirmFlight', () => new SupplierRejectedError('SOLD_OUT', 'gone'));
    await saga.run('b-1');
    expect(participants.calls.filter((call) => call === 'confirmFlight')).toHaveLength(1);
  });

  it('stays COMPENSATING when an undo step fails, and finishes on a later run', async () => {
    const { store, participants, saga } = setup();
    participants
      .failOn('confirmFlight', () => new SupplierRejectedError('HOLD_EXPIRED', 'expired'))
      .failOn('voidPayment', unavailable, 3);
    const first = await saga.run('b-1');
    expect(first.status).toBe('COMPENSATING');
    expect(store.errors).toEqual(['timeout']);

    const second = await saga.run('b-1');
    expect(second.status).toBe('FAILED');
    expect(second.failureCode).toBe('FLIGHT_CONFIRMATION_FAILED');
    // Compensation steps are idempotent, so repeating cancel and release is safe.
    expect(participants.calls.filter((call) => call === 'releaseInventory')).toHaveLength(2);
  });

  it('resumes from a persisted intermediate state without repeating finished steps', async () => {
    const { participants, saga } = setup({
      status: 'FLIGHT_CONFIRMED',
      paymentAuthorizationId: 'auth_1',
      inventoryConfirmedAt: clock.now(),
      flightRecordLocator: 'XYZ789',
    });
    const result = await saga.run('b-1');
    expect(result.status).toBe('CONFIRMED');
    expect(participants.calls).toEqual(['capturePayment']);
  });

  it('resumes compensation for a booking left in COMPENSATING', async () => {
    const { participants, saga } = setup({
      status: 'COMPENSATING',
      paymentAuthorizationId: 'auth_1',
      failureCode: 'PAYMENT_CAPTURE_FAILED',
    });
    expect((await saga.run('b-1')).status).toBe('FAILED');
    expect(participants.calls).toEqual(['cancelFlight', 'releaseInventory', 'voidPayment']);
  });

  it('does not void when no authorization exists', async () => {
    const { participants, saga } = setup({ status: 'COMPENSATING', hasFlight: false });
    await saga.run('b-1');
    expect(participants.calls).toEqual(['releaseInventory']);
  });

  it('stops and reloads when another executor moved the booking', async () => {
    const { store, saga } = setup();
    store.conflictOn = 'INVENTORY_CONFIRMED';
    const result = await saga.run('b-1');
    expect(result.status).toBe('PAYMENT_AUTHORIZED');
  });
});
