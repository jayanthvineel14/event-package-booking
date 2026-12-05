import {
  applyBasisPoints,
  assertCents,
  formatBasisPoints,
  multiplyCents,
  sumCents,
} from './money.js';

describe('money', () => {
  it('rejects non-integer amounts', () => {
    expect(() => assertCents(10.5)).toThrow(RangeError);
    expect(() => sumCents([100, 0.1])).toThrow(RangeError);
    expect(() => multiplyCents(100, 1.5)).toThrow(RangeError);
  });

  it('sums and multiplies integer cents', () => {
    expect(sumCents([])).toBe(0);
    expect(sumCents([1_999, 1, -500])).toBe(1_500);
    expect(multiplyCents(129_900, 3)).toBe(389_700);
  });

  it('applies basis points half-up for taxes', () => {
    expect(applyBasisPoints(10_000, 1_200, 'half-up')).toBe(1_200);
    // 1,234 x 12.5% = 154.25 -> 154; 1,236 x 12.5% = 154.5 -> 155
    expect(applyBasisPoints(1_234, 1_250, 'half-up')).toBe(154);
    expect(applyBasisPoints(1_236, 1_250, 'half-up')).toBe(155);
  });

  it('rounds discounts down so they never exceed the stated rate', () => {
    // 1,999 x 5% = 99.95 -> 99
    expect(applyBasisPoints(1_999, 500, 'down')).toBe(99);
    expect(applyBasisPoints(0, 500, 'down')).toBe(0);
  });

  it('refuses negative amounts and invalid rates', () => {
    expect(() => applyBasisPoints(-100, 500, 'down')).toThrow(RangeError);
    expect(() => applyBasisPoints(100, -1, 'down')).toThrow(RangeError);
    expect(() => applyBasisPoints(100, 2.5, 'down')).toThrow(RangeError);
  });

  it('formats basis points as a percentage', () => {
    expect(formatBasisPoints(1_200)).toBe('12.00%');
    expect(formatBasisPoints(825)).toBe('8.25%');
  });
});
