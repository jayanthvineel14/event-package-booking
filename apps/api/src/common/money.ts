/**
 * Money is handled as integer cents everywhere. Floating point never touches an amount:
 * percentages are expressed in basis points (1 bp = 0.01%) and applied with integer math.
 */
export type Cents = number;

export function assertCents(value: number, label = 'amount'): Cents {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be an integer number of cents, received ${value}`);
  }
  return value;
}

export function sumCents(values: readonly Cents[]): Cents {
  return values.reduce((total, value) => assertCents(total + assertCents(value)), 0);
}

export function multiplyCents(unit: Cents, quantity: number): Cents {
  assertCents(unit, 'unit amount');
  if (!Number.isSafeInteger(quantity)) {
    throw new RangeError(`quantity must be an integer, received ${quantity}`);
  }
  return assertCents(unit * quantity);
}

export type Rounding = 'half-up' | 'down';

/**
 * Applies a basis-point rate to a non-negative amount.
 * `half-up` is used for taxes; `down` is used for discounts so a discount never exceeds its rate.
 */
export function applyBasisPoints(amount: Cents, basisPoints: number, rounding: Rounding): Cents {
  assertCents(amount);
  if (amount < 0) {
    throw new RangeError('basis points can only be applied to non-negative amounts');
  }
  if (!Number.isSafeInteger(basisPoints) || basisPoints < 0) {
    throw new RangeError(`basis points must be a non-negative integer, received ${basisPoints}`);
  }
  const scaled = amount * basisPoints;
  if (!Number.isSafeInteger(scaled)) {
    throw new RangeError('amount is too large to apply a rate safely');
  }
  const whole = Math.floor(scaled / 10_000);
  if (rounding === 'down') {
    return whole;
  }
  const remainder = scaled % 10_000;
  return remainder >= 5_000 ? whole + 1 : whole;
}

export function formatBasisPoints(basisPoints: number): string {
  return `${(basisPoints / 100).toFixed(2)}%`;
}
