import { normalizeChanges } from './inventory.repository.js';

describe('normalizeChanges', () => {
  it('merges duplicate SKUs and sorts so locks are always taken in the same order', () => {
    expect(
      normalizeChanges([
        { sku: 'ROOM:x:2027-11-20', quantity: 1 },
        { sku: 'PASS:a', quantity: 2 },
        { sku: 'ROOM:x:2027-11-19', quantity: 1 },
        { sku: 'PASS:a', quantity: 1 },
      ]),
    ).toEqual([
      { sku: 'PASS:a', quantity: 3 },
      { sku: 'ROOM:x:2027-11-19', quantity: 1 },
      { sku: 'ROOM:x:2027-11-20', quantity: 1 },
    ]);
  });

  it('rejects zero, negative and fractional quantities', () => {
    expect(() => normalizeChanges([{ sku: 'PASS:a', quantity: 0 }])).toThrow(RangeError);
    expect(() => normalizeChanges([{ sku: 'PASS:a', quantity: -1 }])).toThrow(RangeError);
    expect(() => normalizeChanges([{ sku: 'PASS:a', quantity: 1.5 }])).toThrow(RangeError);
  });
});
