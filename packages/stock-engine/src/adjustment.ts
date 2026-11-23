// postAdjustment (docs/04): count differences, damage, loss, expiry, other; opening balances.
// Decrease: from the given batch, or FIFO when no batch is given. Increase / opening: a new batch at unit_cost.
import { dec, qty, unitCost } from '@ezitrd/shared';
import { planConsumption } from './consume';
import { invalidState, notFound, validation } from './errors';
import { applyMovement, audit, checkPostingDate, createBatch, nextNumber, type EngineCtx } from './ledger';

export async function postAdjustment(ctx: EngineCtx, adjustmentId: string): Promise<{ id: string; number: string }> {
  const { trx, tenantId } = ctx;
  const a = await trx
    .selectFrom('stock_adjustment')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', adjustmentId)
    .forUpdate()
    .executeTakeFirst();
  if (!a) throw notFound('stock adjustment', adjustmentId);
  if (a.status !== 'draft') throw invalidState('stock adjustment', a.status, 'draft');
  await checkPostingDate(ctx, a.adjustment_date);

  const lines = await trx
    .selectFrom('adjustment_line')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('adjustment_id', '=', adjustmentId)
    .orderBy('line_no')
    .orderBy('id')
    .execute();
  if (lines.length === 0) throw validation('An adjustment needs at least one line');

  const decreases = lines.filter((l) => dec(l.qty_delta).isNegative());
  const increases = lines.filter((l) => dec(l.qty_delta).isPositive());
  if (a.reason === 'opening' && decreases.length) throw validation('Opening balances can only add stock');
  for (const l of increases) {
    if (l.unit_cost === null) throw validation('Unit cost is required when adding stock', { lineId: l.id });
    if (l.batch_id) throw validation('Adding stock creates a new batch; leave the batch empty', { lineId: l.id });
  }

  // Decreases: lock + plan everything first, so a shortage writes nothing.
  const plan = await planConsumption(
    ctx,
    a.store_id,
    decreases.map((l) => ({ lineId: l.id, itemId: l.item_id, qty: qty(dec(l.qty_delta).negated()), batchId: l.batch_id })),
  );
  for (const l of decreases) {
    for (const sl of plan.get(l.id)!) {
      await applyMovement(ctx, {
        type: 'adjustment_out',
        date: a.adjustment_date,
        itemId: l.item_id,
        storeId: a.store_id,
        batchId: sl.batchId,
        qtyDelta: dec(sl.qty).negated(),
        unitCost: sl.unitCost,
        docType: 'adjustment',
        docId: a.id,
        docLineId: l.id,
      });
    }
  }

  const opening = a.reason === 'opening';
  for (const l of increases) {
    const cost = unitCost(l.unit_cost!);
    const batch = await createBatch(ctx, {
      itemId: l.item_id,
      storeId: a.store_id,
      sourceType: opening ? 'opening' : 'adjustment',
      sourceId: a.id,
      receivedDate: a.adjustment_date,
      qtyReceived: qty(l.qty_delta),
      unitCost: cost,
    });
    await applyMovement(ctx, {
      type: opening ? 'opening' : 'adjustment_in',
      date: a.adjustment_date,
      itemId: l.item_id,
      storeId: a.store_id,
      batchId: batch.id,
      qtyDelta: dec(l.qty_delta),
      unitCost: cost,
      docType: 'adjustment',
      docId: a.id,
      docLineId: l.id,
    });
  }

  const number = await nextNumber(ctx, 'ADJ');
  await trx
    .updateTable('stock_adjustment')
    .set({ number, status: 'posted' })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', a.id)
    .execute();
  await audit(ctx, 'stock_adjustment.post', 'stock_adjustment', a.id, { status: 'draft' }, {
    number,
    reason: a.reason,
    lines: lines.map((l) => ({ itemId: l.item_id, qtyDelta: l.qty_delta, batchId: l.batch_id, unitCost: l.unit_cost })),
  });
  return { id: a.id, number };
}
