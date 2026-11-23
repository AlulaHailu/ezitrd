// Money and quantity helpers. NEVER use JS numbers for money or quantity: values travel as strings and are
// computed with decimal.js. Precision (CLAUDE.md): money 2 dp, unit cost 4 dp, quantity 3 dp, half-up rounding.
import Decimal from 'decimal.js';

// A private Decimal constructor so global Decimal settings elsewhere cannot change our rounding.
export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Dec = InstanceType<typeof D>;
export type DecInput = string | Dec;

const STRICT_NUMBER = /^-?\d+(\.\d+)?$/;

/** Parse a decimal string strictly ("12.50" ok; "1e3", " 12", "12," and JS numbers rejected). */
export function dec(v: DecInput): Dec {
  if (typeof v !== 'string') return v;
  if (!STRICT_NUMBER.test(v)) throw new Error(`not a decimal string: ${JSON.stringify(v)}`);
  return new D(v);
}

export const round2 = (v: DecInput): Dec => dec(v).toDecimalPlaces(2, D.ROUND_HALF_UP);
export const round3 = (v: DecInput): Dec => dec(v).toDecimalPlaces(3, D.ROUND_HALF_UP);
export const round4 = (v: DecInput): Dec => dec(v).toDecimalPlaces(4, D.ROUND_HALF_UP);

/** Wire/DB formats: fixed decimals, as strings. */
export const money = (v: DecInput): string => round2(v).toFixed(2);
export const qty = (v: DecInput): string => round3(v).toFixed(3);
export const unitCost = (v: DecInput): string => round4(v).toFixed(4);

/**
 * Largest-remainder allocation (docs/04-stock-engine.md): split `total` (2 dp) across `weights` in proportion.
 * Exact shares in cents are floored; leftover cents go to the largest fractional remainders, ties to the lowest
 * index. The parts always sum exactly to `total`. Weights must be >= 0 with a positive sum. Total must be >= 0.
 */
export function allocate(total: DecInput, weights: DecInput[]): string[] {
  const totalCents = dec(total).times(100);
  if (!totalCents.isInteger()) throw new Error('allocate: total must have at most 2 decimal places');
  if (totalCents.isNegative()) throw new Error('allocate: total must be >= 0');
  if (weights.length === 0) throw new Error('allocate: no weights');
  const w = weights.map(dec);
  if (w.some((x) => x.isNegative())) throw new Error('allocate: weights must be >= 0');
  const sum = w.reduce((s, x) => s.plus(x), new D(0));
  if (sum.isZero()) throw new Error('allocate: weights sum to zero');

  const exact = w.map((x) => totalCents.times(x).dividedBy(sum));
  const floors = exact.map((x) => x.floor());
  let leftover = totalCents.minus(floors.reduce((s, x) => s.plus(x), new D(0))).toNumber(); // small integer (< n)

  const order = exact
    .map((x, i) => ({ i, rem: x.minus(floors[i]!) }))
    .sort((p, q) => q.rem.comparedTo(p.rem) || p.i - q.i);
  const cents = [...floors];
  for (const { i } of order) {
    if (leftover <= 0) break;
    cents[i] = cents[i]!.plus(1);
    leftover -= 1;
  }
  return cents.map((c) => c.dividedBy(100).toFixed(2));
}
