// Transfers between stores (docs/04): dispatch (stock leaves), receive (child batches), cancel (reverse).
import { sql } from '@ezitrd/db';
import { allocate, dec, money, unitCost } from '@ezitrd/shared';
import { planConsumption } from './consume';
import { invalidState, notFound, StockError, validation } from './errors';
import { applyMovement, audit, checkPostingDate, createBatch, tenantToday, type EngineCtx } from './ledger';

async function lockTransfer(ctx: EngineCtx, id: string) {
  const t = await ctx.trx
    .selectFrom('transfer')
    .selectAll()
    .where('tenant_id', '=', ctx.tenantId)
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!t) throw notFound('transfer', id);
  return t;
}

export async function dispatchTransfer(ctx: EngineCtx, transferId: string): Promise<void> {
  const { trx, tenantId } = ctx;
  const t = await lockTransfer(ctx, transferId);
  if (t.status !== 'draft') throw invalidState('transfer', t.status, 'draft');
  await checkPostingDate(ctx, t.transfer_date);

  const lines = await trx
    .selectFrom('transfer_line')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('transfer_id', '=', transferId)
    .orderBy('line_no')
    .orderBy('id')
    .execute();
  if (lines.length === 0) throw validation('A transfer needs at least one line');

  const plan = await planConsumption(
    ctx,
    t.from_store_id,
    lines.map((l) => ({ lineId: l.id, itemId: l.item_id, qty: l.qty })),
  );

  // Transfer cost per unit: allocate extra_cost by the quantity of each consumed slice (D-97).
  const rows = lines.flatMap((l) => plan.get(l.id)!.map((sl) => ({ line: l, sl })));
  const parts = dec(t.extra_cost).isZero() ? rows.map(() => '0.00') : allocate(money(t.extra_cost), rows.map((r) => r.sl.qty));

  for (const [i, { line, sl }] of rows.entries()) {
    await trx
      .insertInto('transfer_line_batch')
      .values({
        tenant_id: tenantId,
        transfer_line_id: line.id,
        source_batch_id: sl.batchId,
        qty: sl.qty,
        source_unit_cost: sl.unitCost,
        transfer_unit_cost: unitCost(dec(parts[i]!).dividedBy(sl.qty)),
      })
      .execute();
    await applyMovement(ctx, {
      type: 'transfer_out',
      date: t.transfer_date,
      itemId: line.item_id,
      storeId: t.from_store_id,
      batchId: sl.batchId,
      qtyDelta: dec(sl.qty).negated(),
      unitCost: sl.unitCost,
      docType: 'transfer',
      docId: t.id,
      docLineId: line.id,
    });
  }

  await trx.updateTable('transfer').set({ status: 'in_transit' }).where('tenant_id', '=', tenantId).where('id', '=', t.id).execute();
  await audit(ctx, 'transfer.dispatch', 'transfer', t.id, { status: 'draft' }, { status: 'in_transit', number: t.number });
}

export async function receiveTransfer(ctx: EngineCtx, transferId: string, receivedDate: string): Promise<void> {
  const { trx, tenantId } = ctx;
  const t = await lockTransfer(ctx, transferId);
  if (t.status !== 'in_transit') throw invalidState('transfer', t.status, 'in_transit');
  if (receivedDate < t.transfer_date) {
    throw new StockError('DATE_NOT_ALLOWED', 'Received date is before the transfer date', { date: receivedDate, reason: 'before_dispatch' });
  }
  await checkPostingDate(ctx, receivedDate);

  const rows = await trx
    .selectFrom('transfer_line_batch as tlb')
    .innerJoin('transfer_line as tl', (j) => j.onRef('tl.tenant_id', '=', 'tlb.tenant_id').onRef('tl.id', '=', 'tlb.transfer_line_id'))
    .innerJoin('batch as b', (j) => j.onRef('b.tenant_id', '=', 'tlb.tenant_id').onRef('b.id', '=', 'tlb.source_batch_id'))
    .select(['tlb.id', 'tlb.qty', 'tlb.source_unit_cost', 'tlb.transfer_unit_cost', 'tlb.source_batch_id', 'tl.id as line_id', 'tl.item_id', 'b.received_date'])
    .where('tlb.tenant_id', '=', tenantId)
    .where('tl.transfer_id', '=', transferId)
    .orderBy('tl.line_no')
    .orderBy('tl.id')
    .orderBy('b.received_date')
    .orderBy('b.created_at')
    .orderBy('b.id')
    .execute();

  for (const r of rows) {
    const cost = unitCost(dec(r.source_unit_cost).plus(r.transfer_unit_cost));
    const child = await createBatch(ctx, {
      itemId: r.item_id,
      storeId: t.to_store_id,
      sourceType: 'transfer',
      sourceId: t.id,
      parentBatchId: r.source_batch_id,
      receivedDate: r.received_date, // keeps FIFO age (D-33)
      qtyReceived: r.qty,
      unitCost: cost,
    });
    await applyMovement(ctx, {
      type: 'transfer_in',
      date: receivedDate,
      itemId: r.item_id,
      storeId: t.to_store_id,
      batchId: child.id,
      qtyDelta: dec(r.qty),
      unitCost: cost,
      docType: 'transfer',
      docId: t.id,
      docLineId: r.line_id,
    });
    await trx.updateTable('transfer_line_batch').set({ dest_batch_id: child.id }).where('tenant_id', '=', tenantId).where('id', '=', r.id).execute();
  }

  await trx
    .updateTable('transfer')
    .set({ status: 'received', received_date: receivedDate })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', t.id)
    .execute();
  await audit(ctx, 'transfer.receive', 'transfer', t.id, { status: 'in_transit' }, { status: 'received', receivedDate });
}

/** Draft: just cancelled. In transit: stock goes back to the ORIGINAL batches; transfer cost is dropped. */
export async function cancelTransfer(ctx: EngineCtx, transferId: string): Promise<void> {
  const { trx, tenantId } = ctx;
  const t = await lockTransfer(ctx, transferId);
  if (t.status !== 'draft' && t.status !== 'in_transit') throw invalidState('transfer', t.status, 'draft or in_transit');

  if (t.status === 'in_transit') {
    const today = await tenantToday(ctx);
    await checkPostingDate(ctx, today);
    const outs = await trx
      .selectFrom('stock_movement')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('doc_type', '=', 'transfer')
      .where('doc_id', '=', t.id)
      .where('movement_type', '=', 'transfer_out')
      .orderBy('item_id')
      .orderBy('id')
      .execute();
    for (const m of outs) {
      await applyMovement(ctx, {
        type: 'transfer_in',
        date: today,
        itemId: m.item_id,
        storeId: m.store_id,
        batchId: m.batch_id,
        qtyDelta: dec(m.qty_delta).negated(),
        unitCost: m.unit_cost,
        docType: 'transfer',
        docId: t.id,
        docLineId: m.doc_line_id,
        reversesMovementId: m.id,
      });
    }
  }

  await trx.updateTable('transfer').set({ status: 'cancelled' }).where('tenant_id', '=', tenantId).where('id', '=', t.id).execute();
  await audit(ctx, 'transfer.cancel', 'transfer', t.id, { status: t.status }, { status: 'cancelled' });
}

/** Value of goods in transit (belongs to no store): Σ qty × (source + transfer cost) of in-transit transfers. */
export async function inTransitValue(ctx: EngineCtx): Promise<string> {
  const { rows } = await sql<{ v: string | null }>`
    SELECT sum(round(tlb.qty * (tlb.source_unit_cost + tlb.transfer_unit_cost), 2)) AS v
    FROM transfer_line_batch tlb
    JOIN transfer_line tl ON tl.tenant_id = tlb.tenant_id AND tl.id = tlb.transfer_line_id
    JOIN transfer t ON t.tenant_id = tl.tenant_id AND t.id = tl.transfer_id
    WHERE t.tenant_id = ${ctx.tenantId} AND t.status = 'in_transit'`.execute(ctx.trx);
  return money(rows[0]?.v ?? '0');
}
