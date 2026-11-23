// Unit tests: pure FIFO planning and T9 (largest-remainder allocation).
import { describe, expect, it } from 'vitest';
import { allocate } from '@ezitrd/shared';
import { sliceCost, StockError, takeFifo, type FifoRow } from '../src';

const rows = (): FifoRow[] => [
  { batchId: 'A', qtyOnHand: '100.000', unitCost: '55.0000' },
  { batchId: 'B', qtyOnHand: '100.000', unitCost: '60.0000' },
];

describe('takeFifo', () => {
  it('takes oldest first and reduces the queue', () => {
    const q = rows();
    const s = takeFifo(q, '150', 'item', 'store');
    expect(s).toEqual([
      { batchId: 'A', qty: '100.000', unitCost: '55.0000' },
      { batchId: 'B', qty: '50.000', unitCost: '60.0000' },
    ]);
    expect(sliceCost(s).toFixed(2)).toBe('8500.00');
    expect(q.map((r) => r.qtyOnHand)).toEqual(['0.000', '50.000']);
    expect(takeFifo(q, '20.5', 'item', 'store')).toEqual([{ batchId: 'B', qty: '20.500', unitCost: '60.0000' }]);
  });

  it('throws INSUFFICIENT_STOCK with requested and available, and leaves the queue untouched', () => {
    const q = rows();
    let err: unknown;
    try {
      takeFifo(q, '200.001', 'item', 'store');
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(StockError);
    expect((err as StockError).details).toMatchObject({ requested: '200.001', available: '200.000' });
    expect(q.map((r) => r.qtyOnHand)).toEqual(['100.000', '100.000']);
  });

  it('slice cost rounds each slice to 2 dp', () => {
    expect(sliceCost([{ batchId: 'x', qty: '3.000', unitCost: '1653.3175' }]).toFixed(2)).toBe('4959.95');
  });
});

describe('T9: allocate', () => {
  it('100.00 over [1,1,1] -> 33.34, 33.33, 33.33', () => {
    expect(allocate('100.00', ['1', '1', '1'])).toEqual(['33.34', '33.33', '33.33']);
  });
  it('0.01 over [1,1] -> 0.01, 0.00', () => {
    expect(allocate('0.01', ['1', '1'])).toEqual(['0.01', '0.00']);
  });
});
