// Cancelling POSTED purchases, adjustments and purchase returns (D-106...D-108). Real PostgreSQL, app role.
// A cancel never edits history: it writes reversing movements dated today (tenant time zone), keeps the number,
// and refuses when the stock it would take back is no longer there.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import {
  cancelAdjustment, cancelPurchase, cancelPurchaseReturn, dispatchTransfer, postAdjustment, postPurchase,
  postPurchaseReturn, postSale, StockError, withStockRetry, type PurchasePaymentInput,
} from '../src';
import {
  balanceOf, draftAdjustment, draftPurchase, draftPurchaseReturn, draftSale, draftTransfer, makeFx, mismatches,
  onHand, valuation, type Fx,
} from './fixtures';

const db = inject('testDb');
let fx: Fx;
let store2: string;

beforeAll(async () => {
  fx = await makeFx(db, 4);
  store2 = await fx.store('CANC2');
});
afterAll(async () => {
  expect(await mismatches(fx)).toEqual([]);
  await fx.app.destroy();
  await fx.platform.destroy();
});

async function expectStockError(p: Promise<unknown>, code: string): Promise<StockError> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(StockError);
  expect((e as StockError).code).toBe(code);
  return e as StockError;
}

const buy = (d: Parameters<typeof draftPurchase>[2], payment?: PurchasePaymentInput) =>
  fx.run(async (ctx) => {
    const { id, lineIds } = await draftPurchase(fx, ctx.trx, d);
    return { ...(await postPurchase(ctx, id, { payment })), lineIds };
  });

const movementsOf = (docType: string, docId: string) =>
  fx.run(({ trx }) =>
    trx
      .selectFrom('stock_movement')
      .select(['id', 'movement_type', 'qty_delta', 'unit_cost', 'movement_date', 'reverses_movement_id', 'batch_id'])
      .where('doc_type', '=', docType)
      .where('doc_id', '=', docId)
      .orderBy('recorded_at')
      .orderBy('id')
      .execute(),
  );

describe('cancelPurchase', () => {
  it('reverses every receipt movement, keeps the number, records reason/actor, stock and value back to before', async () => {
    const item = await fx.item('CP whole');
    const before = await valuation(fx, fx.t.storeId);
    const p = await buy({ storeId: fx.t.storeId, date: fx.days(-2), lines: [{ itemId: item, qty: '40', price: '25' }], costs: [{ amount: '80' }] });
    expect(await onHand(fx, fx.t.storeId, item)).toBe('40.000');

    await fx.run((ctx) => cancelPurchase(ctx, p.id, 'Entered twice'));

    expect(await onHand(fx, fx.t.storeId, item)).toBe('0.000');
    expect(await valuation(fx, fx.t.storeId)).toBe(before);
    const mv = await movementsOf('purchase', p.id);
    expect(mv).toHaveLength(2);
    expect(mv[1]).toMatchObject({ movement_type: 'purchase_in', qty_delta: '-40.000', unit_cost: '27.0000', movement_date: fx.today, reverses_movement_id: mv[0]!.id });
    const row = await fx.run(({ trx }) =>
      trx.selectFrom('purchase').select(['status', 'number', 'cancel_reason', 'cancelled_by', 'cancelled_at']).where('id', '=', p.id).executeTakeFirstOrThrow(),
    );
    expect(row).toMatchObject({ status: 'cancelled', number: p.number, cancel_reason: 'Entered twice', cancelled_by: fx.t.adminUserId });
    expect(row.cancelled_at).not.toBeNull();
    const audit = await fx.run(({ trx }) => trx.selectFrom('audit_log').select('action').where('entity_id', '=', p.id).where('action', '=', 'purchase.cancel').execute());
    expect(audit).toHaveLength(1);
  });

  it('refuses a second cancel (INVALID_STATE) and needs a reason (VALIDATION)', async () => {
    const item = await fx.item('CP twice');
    const p = await buy({ storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, qty: '5', price: '10' }] });
    await expectStockError(fx.run((ctx) => cancelPurchase(ctx, p.id, '   ')), 'VALIDATION');
    await fx.run((ctx) => cancelPurchase(ctx, p.id, 'wrong vendor'));
    await expectStockError(fx.run((ctx) => cancelPurchase(ctx, p.id, 'again')), 'INVALID_STATE');
  });

  it('refuses when part of the stock was sold, moved or returned; nothing is written', async () => {
    const item = await fx.item('CP used');
    const p = await buy({ storeId: fx.t.storeId, date: fx.days(-1), lines: [{ itemId: item, qty: '10', price: '10' }] });
    await withStockRetry(() => fx.run(async (ctx) => postSale(ctx, await draftSale(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, qty: '1', price: '20' }] }))));
    const e = await expectStockError(fx.run((ctx) => cancelPurchase(ctx, p.id, 'x')), 'INVALID_STATE');
    expect(e.details).toMatchObject({ reason: 'stock_used' });
    expect(await onHand(fx, fx.t.storeId, item)).toBe('9.000');
    expect(await movementsOf('purchase', p.id)).toHaveLength(1);

    const item2 = await fx.item('CP moved');
    const p2 = await buy({ storeId: fx.t.storeId, date: fx.days(-1), lines: [{ itemId: item2, qty: '10', price: '10' }] });
    await fx.run(async (ctx) => dispatchTransfer(ctx, await draftTransfer(fx, ctx.trx, { from: fx.t.storeId, to: store2, date: fx.today, lines: [{ itemId: item2, qty: '10' }] })));
    await expectStockError(fx.run((ctx) => cancelPurchase(ctx, p2.id, 'x')), 'INVALID_STATE');
  });

  it('refuses a purchase with a payment recorded (void the payment first, Phase 4)', async () => {
    const item = await fx.item('CP paid');
    const p = await buy({ storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, qty: '2', price: '50' }] }, { amount: '100', method: 'cash' });
    const e = await expectStockError(fx.run((ctx) => cancelPurchase(ctx, p.id, 'x')), 'INVALID_STATE');
    expect(e.details).toMatchObject({ reason: 'has_payment' });
    expect(await onHand(fx, fx.t.storeId, item)).toBe('2.000');
  });

  it('takes the received quantity off the purchase order and reopens its status', async () => {
    const item = await fx.item('CP order');
    const po = await fx.run(async ({ trx }) => {
      const { rows } = await import('@ezitrd/db').then(({ sql }) => sql<{ n: string }>`SELECT next_doc_number('PO') AS n`.execute(trx));
      const o = await trx.insertInto('purchase_order').values({ tenant_id: fx.t.id, number: rows[0]!.n, vendor_id: fx.vendorId, order_date: fx.days(-3), status: 'sent' }).returning('id').executeTakeFirstOrThrow();
      const l = await trx.insertInto('purchase_order_line').values({ tenant_id: fx.t.id, order_id: o.id, item_id: item, qty_ordered: '10', unit_price: '5', line_no: 1 }).returning('id').executeTakeFirstOrThrow();
      return { id: o.id, line: l.id };
    });
    const orderState = () =>
      fx.run(async ({ trx }) => ({
        status: (await trx.selectFrom('purchase_order').select('status').where('id', '=', po.id).executeTakeFirstOrThrow()).status,
        received: (await trx.selectFrom('purchase_order_line').select('qty_received').where('id', '=', po.line).executeTakeFirstOrThrow()).qty_received,
      }));
    const p1 = await buy({ storeId: fx.t.storeId, date: fx.days(-2), orderId: po.id, lines: [{ itemId: item, qty: '4', price: '5', orderLineId: po.line }] });
    const p2 = await buy({ storeId: fx.t.storeId, date: fx.days(-1), orderId: po.id, lines: [{ itemId: item, qty: '6', price: '5', orderLineId: po.line }] });
    expect(await orderState()).toEqual({ status: 'received', received: '10.000' });
    await fx.run((ctx) => cancelPurchase(ctx, p2.id, 'x'));
    expect(await orderState()).toEqual({ status: 'partially_received', received: '4.000' });
    await fx.run((ctx) => cancelPurchase(ctx, p1.id, 'x'));
    expect(await orderState()).toEqual({ status: 'sent', received: '0.000' });
  });

  it('a draft or another tenant id is not cancellable here', async () => {
    const item = await fx.item('CP draft');
    const id = await fx.run(async (ctx) => (await draftPurchase(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, qty: '1', price: '1' }] })).id);
    await expectStockError(fx.run((ctx) => cancelPurchase(ctx, id, 'x')), 'INVALID_STATE');
    const fxB = await makeFx(db, 1);
    try {
      await expectStockError(fxB.run((ctx) => cancelPurchase(ctx, id, 'x')), 'NOT_FOUND');
    } finally {
      await fxB.app.destroy();
      await fxB.platform.destroy();
    }
  });
});

describe('cancelAdjustment', () => {
  it('increase / opening: the new batch is taken back; refused once any of it was used', async () => {
    const item = await fx.item('CA in');
    const a = await fx.run(async (ctx) => {
      const id = await draftAdjustment(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.days(-1), reason: 'opening', lines: [{ itemId: item, qtyDelta: '12', unitCost: '30' }] });
      return postAdjustment(ctx, id);
    });
    await fx.run((ctx) => cancelAdjustment(ctx, a.id, 'wrong count'));
    expect(await onHand(fx, fx.t.storeId, item)).toBe('0.000');
    const mv = await movementsOf('adjustment', a.id);
    expect(mv.map((m) => [m.movement_type, m.qty_delta])).toEqual([['opening', '12.000'], ['opening', '-12.000']]);

    const b = await fx.run(async (ctx) => postAdjustment(ctx, await draftAdjustment(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, reason: 'count', lines: [{ itemId: item, qtyDelta: '5', unitCost: '30' }] })));
    await withStockRetry(() => fx.run(async (ctx) => postSale(ctx, await draftSale(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, qty: '1', price: '40' }] }))));
    await expectStockError(fx.run((ctx) => cancelAdjustment(ctx, b.id, 'x')), 'INVALID_STATE');
  });

  it('decrease: the quantity goes back into the same batch at the same cost', async () => {
    const item = await fx.item('CA out');
    const p = await buy({ storeId: fx.t.storeId, date: fx.days(-2), lines: [{ itemId: item, qty: '20', price: '7' }] });
    const a = await fx.run(async (ctx) => postAdjustment(ctx, await draftAdjustment(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, reason: 'damage', lines: [{ itemId: item, qtyDelta: '-3', batchId: p.lines[0]!.batchId }] })));
    expect(await balanceOf(fx, p.lines[0]!.batchId)).toBe('17.000');
    await fx.run((ctx) => cancelAdjustment(ctx, a.id, 'found them'));
    expect(await balanceOf(fx, p.lines[0]!.batchId)).toBe('20.000');
    const mv = await movementsOf('adjustment', a.id);
    expect(mv[1]).toMatchObject({ movement_type: 'adjustment_out', qty_delta: '3.000', unit_cost: '7.0000', batch_id: p.lines[0]!.batchId, reverses_movement_id: mv[0]!.id });
  });
});

describe('cancelPurchaseReturn', () => {
  it('puts the goods back into the original batch; the purchase can then be cancelled', async () => {
    const item = await fx.item('CR back');
    const p = await buy({ storeId: fx.t.storeId, date: fx.days(-2), lines: [{ itemId: item, qty: '10', price: '9' }] });
    const r = await fx.run(async (ctx) =>
      postPurchaseReturn(ctx, await draftPurchaseReturn(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, purchaseId: p.id, lines: [{ itemId: item, batchId: p.lines[0]!.batchId, qty: '4', purchaseLineId: p.lineIds[0] }] })),
    );
    await expectStockError(fx.run((ctx) => cancelPurchase(ctx, p.id, 'x')), 'INVALID_STATE');
    await fx.run((ctx) => cancelPurchaseReturn(ctx, r.id, 'vendor refused'));
    expect(await balanceOf(fx, p.lines[0]!.batchId)).toBe('10.000');
    const mv = await movementsOf('purchase_return', r.id);
    expect(mv[1]).toMatchObject({ movement_type: 'purchase_return_out', qty_delta: '4.000', reverses_movement_id: mv[0]!.id });
    await expectStockError(fx.run((ctx) => cancelPurchaseReturn(ctx, r.id, 'x')), 'INVALID_STATE');
    await fx.run((ctx) => cancelPurchase(ctx, p.id, 'now possible'));
    expect(await onHand(fx, fx.t.storeId, item)).toBe('0.000');
  });
});

describe('database guard', () => {
  it('a reversal row must point at the movement it reverses (no free negative purchase_in)', async () => {
    const item = await fx.item('CG guard');
    const p = await buy({ storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, qty: '1', price: '1' }] });
    const err = await fx
      .run(({ trx }) =>
        trx
          .insertInto('stock_movement')
          .values({ tenant_id: fx.t.id, movement_date: fx.today, movement_type: 'purchase_in', item_id: item, store_id: fx.t.storeId, batch_id: p.lines[0]!.batchId, qty_delta: '-1', unit_cost: '1', doc_type: 'purchase', doc_id: p.id })
          .execute(),
      )
      .then(
        () => null,
        (e: unknown) => e as { code?: string },
      );
    expect(err?.code).toBe('23514');
  });
});
