import {
  BOOKING_STATUSES,
  canTransition,
  assertTransition,
  IllegalTransitionError,
  isTerminal,
} from './booking-state.js';

describe('booking state machine', () => {
  it.each([
    ['STARTED', 'PAYMENT_AUTHORIZED'],
    ['STARTED', 'FAILED'],
    ['PAYMENT_AUTHORIZED', 'INVENTORY_CONFIRMED'],
    ['INVENTORY_CONFIRMED', 'FLIGHT_CONFIRMED'],
    ['INVENTORY_CONFIRMED', 'CONFIRMED'],
    ['FLIGHT_CONFIRMED', 'CONFIRMED'],
    ['PAYMENT_AUTHORIZED', 'COMPENSATING'],
    ['INVENTORY_CONFIRMED', 'COMPENSATING'],
    ['FLIGHT_CONFIRMED', 'COMPENSATING'],
    ['COMPENSATING', 'FAILED'],
  ] as const)('allows %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(true);
  });

  it.each([
    ['STARTED', 'CONFIRMED'],
    ['STARTED', 'COMPENSATING'],
    ['PAYMENT_AUTHORIZED', 'FLIGHT_CONFIRMED'],
    ['COMPENSATING', 'CONFIRMED'],
    ['FAILED', 'STARTED'],
    ['CONFIRMED', 'COMPENSATING'],
  ] as const)('forbids %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(false);
    expect(() => assertTransition(from, to)).toThrow(IllegalTransitionError);
  });

  it('has exactly two terminal states', () => {
    expect(BOOKING_STATUSES.filter(isTerminal)).toEqual(['CONFIRMED', 'FAILED']);
  });
});
