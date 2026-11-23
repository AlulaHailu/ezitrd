// FIFO consumption shared by sales, transfer dispatch and adjustments.
// Items are processed in ascending item_id order and each item's rows are locked in FIFO order, so concurrent
// postings always take locks in the same order (deadlock avoidance, docs/04 "Concurrency").
import { takeFifo, type FifoRow, type FifoSlice } from './fifo';
import { itemOrder, lockFifo, type EngineCtx } from './ledger';

export interface ConsumeRequest {
  lineId: string;
  itemId: string;
  qty: string;
  batchId?: string | null; // take from this batch only (adjustments, purchase returns)
}

/**
 * Locks and plans consumption for all requests. Writes nothing; the caller writes the movements.
 * Throws INSUFFICIENT_STOCK before anything is written if any line is short.
 */
export async function planConsumption(
  ctx: EngineCtx,
  storeId: string,
  requests: ConsumeRequest[],
): Promise<Map<string, FifoSlice[]>> {
  const result = new Map<string, FifoSlice[]>();
  for (const itemId of itemOrder(requests.map((r) => r.itemId))) {
    const queue = await lockFifo(ctx, storeId, itemId);
    // Specific-batch requests first, so FIFO requests of the same item do not take that batch's stock first.
    const mine = requests.filter((r) => r.itemId === itemId);
    for (const r of [...mine.filter((x) => x.batchId), ...mine.filter((x) => !x.batchId)]) {
      const rows: FifoRow[] = r.batchId ? queue.filter((q) => q.batchId === r.batchId) : queue;
      result.set(r.lineId, takeFifo(rows, r.qty, itemId, storeId));
    }
  }
  return result;
}
