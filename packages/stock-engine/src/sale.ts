// postSale — STOCK PART (docs/04 steps 1-7 without tax and credit control). Phase 3 needs it for the FIFO,
// rollback and concurrency tests (T1, T5, T6, T12). Phase 4 adds credit control, tax lines and payment at sale.
import { sql } from '@ezitrd/db';
import { D, dec, money, round2 } from '@ezitrd/shared';
import { planConsumption } from './consume';
import { invalidState, notFound, validation } from './errors';
import { sliceCost } from './fifo';
import { applyMovement, audit, checkPostingDate, nextNumber, type EngineCtx } from './ledger';

export interface PostedSale {
  id: string;
  number: string;
  subtotal: string;
  discountTotal: string;
  grandTotal: string;
  cogsTotal: string;
  lines: { id: string; cogs: string; slices: { batchId: string; qty: string; unitCost: string }[] }[];
}

export async function postSale(ctx: EngineCtx, saleId: string): Promise<PostedSale> {
  const { trx, tenantId } = ctx;
  const s = await trx
    .selectFrom('sale')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', saleId)
    .forUpdate()
    .executeTakeFirst();
  if (!s) throw notFound('sale', saleId);
  if (s.status !== 'draft') throw invalidState('sale', s.status, 'draft');
  if (s.payment_type === 'credit' && !s.due_date) throw validation('A credit sale needs a due date');
  await checkPostingDate(ctx, s.sale_date);

  const lines = await trx
    .selectFrom('sale_line')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('sale_id', '=', saleId)
    .orderBy('line_no')
    .orderBy('id')
    .execute();
  if (lines.length === 0) throw validation('A sale needs at least one line');

  const plan = await planConsumption(
    ctx,
    s.store_id,
    lines.map((l) => ({ lineId: l.id, itemId: l.item_id, qty: l.qty })),
  );

  let subtotal = new D(0);
  let net = new D(0);
  let cogsTotal = new D(0);
  const out: PostedSale['lines'] = [];
  for (const l of lines) {
    const slices = plan.get(l.id)!;
    for (const sl of slices) {
      await trx
        .insertInto('sale_line_batch')
        .values({ tenant_id: tenantId, sale_line_id: l.id, batch_id: sl.batchId, qty: sl.qty, unit_cost: sl.unitCost })
        .execute();
      await applyMovement(ctx, {
        type: 'sale_out',
        date: s.sale_date,
        itemId: l.item_id,
        storeId: s.store_id,
        batchId: sl.batchId,
        qtyDelta: dec(sl.qty).negated(),
        unitCost: sl.unitCost,
        docType: 'sale',
        docId: s.id,
        docLineId: l.id,
      });
    }
    const gross = round2(dec(l.qty).times(l.unit_price));
    const lineTotal = round2(dec(l.qty).times(l.unit_price).times(new D(100).minus(l.discount_pct)).dividedBy(100));
    const cogs = sliceCost(slices);
    await trx
      .updateTable('sale_line')
      .set({ line_total: money(lineTotal), cogs: money(cogs) })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', l.id)
      .execute();
    subtotal = subtotal.plus(gross);
    net = net.plus(lineTotal);
    cogsTotal = cogsTotal.plus(cogs);
    out.push({ id: l.id, cogs: money(cogs), slices });
  }

  const number = await nextNumber(ctx, 'SAL');
  await trx
    .updateTable('sale')
    .set({
      number,
      status: 'posted',
      posted_at: sql`now()`,
      subtotal: money(subtotal),
      discount_total: money(subtotal.minus(net)),
      grand_total: money(net),
      cogs_total: money(cogsTotal),
    })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', s.id)
    .execute();

  const result: PostedSale = {
    id: s.id,
    number,
    subtotal: money(subtotal),
    discountTotal: money(subtotal.minus(net)),
    grandTotal: money(net),
    cogsTotal: money(cogsTotal),
    lines: out,
  };
  await audit(ctx, 'sale.post', 'sale', s.id, { status: 'draft' }, { number, grandTotal: result.grandTotal, cogsTotal: result.cogsTotal });
  return result;
}
