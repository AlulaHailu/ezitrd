// Pure FIFO planning (no database). Given the batches available for one item in one store, already in FIFO
// order, take `requested` greedily from the oldest. Throws INSUFFICIENT_STOCK if the total is short.
import { D, dec, qty, type Dec } from '@ezitrd/shared';
import { insufficient } from './errors';

export interface FifoRow {
  batchId: string;
  qtyOnHand: string; // numeric(18,3) as string
  unitCost: string; // numeric(18,4) as string
}

export interface FifoSlice {
  batchId: string;
  qty: string;
  unitCost: string;
}

/**
 * Takes from `rows` (mutated: qtyOnHand is reduced) and returns the slices. Mutating lets several lines of the
 * same item consume one locked queue in turn.
 */
export function takeFifo(rows: FifoRow[], requested: string, itemId: string, storeId: string): FifoSlice[] {
  const want = dec(requested);
  if (!want.greaterThan(0)) throw new Error('takeFifo: requested must be > 0');
  const available = rows.reduce((s, r) => s.plus(r.qtyOnHand), new D(0));
  if (available.lessThan(want)) throw insufficient(itemId, storeId, qty(want), qty(available));

  const slices: FifoSlice[] = [];
  let left: Dec = want;
  for (const r of rows) {
    if (left.isZero()) break;
    const onHand = dec(r.qtyOnHand);
    if (onHand.isZero()) continue;
    const take = D.min(onHand, left);
    slices.push({ batchId: r.batchId, qty: qty(take), unitCost: r.unitCost });
    r.qtyOnHand = qty(onHand.minus(take));
    left = left.minus(take);
  }
  return slices;
}

/** COGS of slices: sum of round2(qty x unit_cost) per slice (docs/04 "Numbers and rounding"). */
export function sliceCost(slices: FifoSlice[]): Dec {
  return slices.reduce((s, x) => s.plus(dec(x.qty).times(x.unitCost).toDecimalPlaces(2, D.ROUND_HALF_UP)), new D(0));
}
