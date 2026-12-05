import { takeToken } from './token-bucket.js';

const policy = { capacity: 3, refillPerMinute: 6 };
const t0 = new Date('2027-06-01T12:00:00Z');
const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000);

describe('takeToken', () => {
  it('starts full and allows a burst up to capacity', () => {
    let state = null;
    for (let i = 0; i < 3; i += 1) {
      const result = takeToken(state, policy, t0);
      expect(result.allowed).toBe(true);
      state = result.state;
    }
    const blocked = takeToken(state, policy, t0);
    expect(blocked.allowed).toBe(false);
    // 6 per minute = one token every 10 seconds.
    expect(blocked.retryAfterSeconds).toBe(10);
  });

  it('refills continuously and never above capacity', () => {
    const empty = { tokens: 0, refilledAt: t0 };
    expect(takeToken(empty, policy, at(5)).allowed).toBe(false);
    expect(takeToken(empty, policy, at(5)).retryAfterSeconds).toBe(5);
    expect(takeToken(empty, policy, at(10)).allowed).toBe(true);
    expect(takeToken(empty, policy, at(3_600)).state.tokens).toBe(2);
  });

  it('ignores clocks that move backwards', () => {
    const state = { tokens: 1, refilledAt: at(60) };
    const result = takeToken(state, policy, t0);
    expect(result.allowed).toBe(true);
    expect(result.state.refilledAt).toEqual(at(60));
  });
});
