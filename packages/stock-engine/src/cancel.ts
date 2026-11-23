// Cancelling POSTED documents (D-106...D-108). History is never edited: every movement of the document gets a
// reversing movement with the same type, the opposite sign and reverses_movement_id, dated TODAY (tenant time
// zone, like cancelling a transfer). The document keeps its number and becomes 'cancelled' with who/when/why.
//
// Taking stock back out (a cancelled receipt, opening balance or increase) is only possible while the batch it
// created still holds that quantity in that store. Once any of it was sold, moved or returned, the cancel is
// refused (409 'stock_used'); the user records a purchase return or an adjustment instead.
import { sql } from '@ezitrd/db';
import { dec, qty } from '@ezitrd/shared';
import { invalidState, notFound, StockError, validation } from './errors';
import { refreshOrderStatus } from './purchase';
import { lockDocMoney, refreshDocMoney } from './settle';
import {
  applyMovement, audit, checkPostingDate, itemOrder, lockFifo, tenantToday, type DocType, type EngineCtx, type MovementType,
} from './ledger';

const MAX_REASON = 500;

function cleanReason(reason: string): string {
  const r = (reason ?? '').trim();
  if (!r) throw validation('A reason is required to cancel a posted document', { field: 'reason' });
  if (r.length > MAX_REASON) throw validation(`Reason is longer than ${MAX_REASON} characters`, { field: 'reason' });
  return r;
}

/** Locks, checks and writes the reversing movements of one document. Writes nothing if any check fails. */
async function reverseMovements(ctx: EngineCtx, docType: DocType, docId: string): Promise<number> {
  const { trx, tenantId } = ctx;
  const today = await tenantToday(ctx);
  await checkPostingDate(ctx, today);

  const originals = await trx
    .selectFrom('stock_movement')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('doc_type', '=', docType)
    .where('doc_id', '=', docId)
    .where('reverses_movement_id', 'is', null)
    .orderBy('item_id')
    .orderBy('id')
    .execute();

  // Same lock order as every other posting: items ascending, each item's balance rows in FIFO order.
  const onHand = new Map<string, string>(); // store:batch -> qty locked
  const stores = [...new Set(originals.map((m) => m.store_id))].sort();
  for (const storeId of stores) {
    for (const itemId of itemOrder(originals.filter((m) => m.store_id === storeId).map((m) => m.item_id))) {
      for (const row of await lockFifo(ctx, storeId, itemId)) onHand.set(`${storeId}:${row.batchId}`, row.qtyOnHand);
    }
  }

  const short = originals
    .filter((m) => dec(m.qty_delta).isPositive())
    .map((m) => ({ itemId: m.item_id, batchId: m.batch_id, needed: qty(m.qty_delta), available: qty(onHand.get(`${m.store_id}:${m.batch_id}`) ?? '0') }))
    .filter((s) => dec(s.available).lessThan(s.needed));
  if (short.length) {
    throw new StockError(
      'INVALID_STATE',
      'Some of this stock was already sold, moved or returned, so it cannot be taken back. Record a return or an adjustment instead.',
      { reason: 'stock_used', lines: short },
    );
  }

  for (const m of originals) {
    await applyMovement(ctx, {
      type: m.movement_type as MovementType,
      date: today,
      itemId: m.item_id,
      storeId: m.store_id,
      batchId: m.batch_id,
      qtyDelta: dec(m.qty_delta).negated(),
      unitCost: m.unit_cost,
      docType,
      docId,
      docLineId: m.doc_line_id,
      reversesMovementId: m.id,
    });
  }
  return originals.length;
}

const cancelFields = (ctx: EngineCtx, reason: string) => ({
  status: 'cancelled' as const,
  cancelled_at: sql<Date>`now()`,
  cancelled_by: ctx.userId,
  cancel_reason: reason,
});

/** Payments allocated to a document that are still posted (void ones do not count). */
async function livePayments(ctx: EngineCtx, column: 'purchase_id' | 'purchase_return_id', id: string): Promise<number> {
  const { rows } = await sql<{ n: string }>`
    SELECT count(*) AS n FROM payment_allocation pa
    JOIN payment p ON p.tenant_id = pa.tenant_id AND p.id = pa.payment_id
    WHERE pa.tenant_id = ${ctx.tenantId} AND pa.${sql.ref(column)} = ${id} AND p.status = 'posted'`.execute(ctx.trx);
  return Number(rows[0]!.n);
}

export async function cancelPurchase(ctx: EngineCtx, purchaseId: string, reason: string): Promise<void> {
  const { trx, tenantId } = ctx;
  const why = cleanReason(reason);
  const p = await trx
    .selectFrom('purchase')
    .select(['id', 'status', 'number', 'order_id'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', purchaseId)
    .forUpdate()
    .executeTakeFirst();
  if (!p) throw notFound('purchase', purchaseId);
  if (p.status !== 'posted') throw invalidState('purchase', p.status, 'posted');
  if ((await livePayments(ctx, 'purchase_id', p.id)) > 0) {
    throw new StockError('INVALID_STATE', 'This purchase has a payment recorded. Void the payment first.', { reason: 'has_payment' });
  }
  if (p.order_id) {
    await trx.selectFrom('purchase_order').select('id').where('tenant_id', '=', tenantId).where('id', '=', p.order_id).forUpdate().execute();
  }

  const reversed = await reverseMovements(ctx, 'purchase', p.id);

  if (p.order_id) {
    const lines = await trx
      .selectFrom('purchase_line')
      .select(['order_line_id', 'qty'])
      .where('tenant_id', '=', tenantId)
      .where('purchase_id', '=', p.id)
      .where('order_line_id', 'is not', null)
      .execute();
    for (const l of lines) {
      await trx
        .updateTable('purchase_order_line')
        .set({ qty_received: sql`qty_received - ${qty(l.qty)}::numeric` })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', l.order_line_id!)
        .execute();
    }
    await refreshOrderStatus(ctx, p.order_id);
  }

  await trx.updateTable('purchase').set(cancelFields(ctx, why)).where('tenant_id', '=', tenantId).where('id', '=', p.id).execute();
  await audit(ctx, 'purchase.cancel', 'purchase', p.id, { status: 'posted', number: p.number }, { status: 'cancelled', reason: why, reversedMovements: reversed });
}

export async function cancelAdjustment(ctx: EngineCtx, adjustmentId: string, reason: string): Promise<void> {
  const { trx, tenantId } = ctx;
  const why = cleanReason(reason);
  const a = await trx
    .selectFrom('stock_adjustment')
    .select(['id', 'status', 'number'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', adjustmentId)
    .forUpdate()
    .executeTakeFirst();
  if (!a) throw notFound('stock adjustment', adjustmentId);
  if (a.status !== 'posted') throw invalidState('stock adjustment', a.status, 'posted');
  const reversed = await reverseMovements(ctx, 'adjustment', a.id);
  await trx.updateTable('stock_adjustment').set(cancelFields(ctx, why)).where('tenant_id', '=', tenantId).where('id', '=', a.id).execute();
  await audit(ctx, 'stock_adjustment.cancel', 'stock_adjustment', a.id, { status: 'posted', number: a.number }, { status: 'cancelled', reason: why, reversedMovements: reversed });
}

export async function cancelPurchaseReturn(ctx: EngineCtx, returnId: string, reason: string): Promise<void> {
  const { trx, tenantId } = ctx;
  const why = cleanReason(reason);
  const r = await trx
    .selectFrom('purchase_return')
    .select(['id', 'status', 'number', 'purchase_id'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', returnId)
    .forUpdate()
    .executeTakeFirst();
  if (!r) throw notFound('purchase return', returnId);
  if (r.status !== 'posted') throw invalidState('purchase return', r.status, 'posted');
  if ((await livePayments(ctx, 'purchase_return_id', r.id)) > 0) {
    throw new StockError('INVALID_STATE', 'The credit of this return was already used. Void that payment first.', { reason: 'has_payment' });
  }
  const reversed = await reverseMovements(ctx, 'purchase_return', r.id);
  await trx.updateTable('purchase_return').set(cancelFields(ctx, why)).where('tenant_id', '=', tenantId).where('id', '=', r.id).execute();
  // Its applied credit stops counting: the purchase owes that money again (D-108, D-112).
  if (r.purchase_id) {
    await lockDocMoney(ctx, 'purchase', r.purchase_id);
    await refreshDocMoney(ctx, 'purchase', r.purchase_id);
  }
  await audit(ctx, 'purchase_return.cancel', 'purchase_return', r.id, { status: 'posted', number: r.number }, { status: 'cancelled', reason: why, reversedMovements: reversed });
}
