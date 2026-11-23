// Phase 3 acceptance tests (docs/04-stock-engine.md T1–T7, T9–T14) on a REAL PostgreSQL, through the app role
// (RLS on). T8 (sales return) belongs to Phase 4.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { sql } from '@ezitrd/db';
import {
  cancelTransfer, closePurchaseOrder, dispatchTransfer, inTransitValue, postAdjustment, postPurchase,
  postPurchaseReturn, postSale, receiveTransfer, StockError, withStockRetry, type PurchasePaymentInput,
} from '../src';
import {
  balanceOf, batchById, draftAdjustment, draftPurchase, draftPurchaseReturn, draftSale, draftTransfer, footprint,
  makeFx, mismatches, onHand, valuation, type Fx,
} from './fixtures';

const db = inject('testDb');
let fx: Fx;
let store2: string;

beforeAll(async () => {
  fx = await makeFx(db, 6);
  store2 = await fx.store('BOLE');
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
    const posted = await postPurchase(ctx, id, { payment });
    return { ...posted, lineIds };
  });

const sell = (d: Parameters<typeof draftSale>[2]) =>
  withStockRetry(() => fx.run(async (ctx) => postSale(ctx, await draftSale(fx, ctx.trx, d))));

describe('T1 + T2: landed cost, FIFO sale, transfer with cost', () => {
  let item: string;
  let batchB: string;

  it('T1: A landed 55.00, B 60.00, COGS 8,500, A=0, B=50', async () => {
    item = await fx.item('T1 item');
    const a = await buy({ storeId: fx.t.storeId, date: fx.days(-3), lines: [{ itemId: item, qty: '100', price: '50' }], costs: [{ amount: '500' }] });
    const b = await buy({ storeId: fx.t.storeId, date: fx.days(-2), lines: [{ itemId: item, qty: '100', price: '60' }] });
    expect(a.lines[0]!.landedUnitCost).toBe('55.0000');
    expect(b.lines[0]!.landedUnitCost).toBe('60.0000');
    batchB = b.lines[0]!.batchId;

    const s = await sell({ storeId: fx.t.storeId, date: fx.days(-1), lines: [{ itemId: item, qty: '150', price: '80' }] });
    expect(s.cogsTotal).toBe('8500.00');
    expect(s.lines[0]!.slices).toEqual([
      { batchId: a.lines[0]!.batchId, qty: '100.000', unitCost: '55.0000' },
      { batchId: batchB, qty: '50.000', unitCost: '60.0000' },
    ]);
    expect(await balanceOf(fx, a.lines[0]!.batchId)).toBe('0.000');
    expect(await balanceOf(fx, batchB)).toBe('50.000');
  });

  it('T2: transfer 40 of B with cost 200 -> child 65.00; valuation 3,000 -> 3,200', async () => {
    expect(await valuation(fx, fx.t.storeId)).not.toBe('0.00');
    const before = await fx.run(async ({ trx }) => {
      const { rows } = await sql<{ v: string }>`
        SELECT sum(round(sb.qty_on_hand * b.unit_cost, 2))::text AS v FROM stock_balance sb JOIN batch b ON b.id = sb.batch_id
        WHERE sb.item_id = ${item}`.execute(trx);
      return rows[0]!.v;
    });
    expect(before).toBe('3000.00');

    const trf = await fx.run(async (ctx) => {
      const id = await draftTransfer(fx, ctx.trx, { from: fx.t.storeId, to: store2, date: fx.days(-1), extraCost: '200', lines: [{ itemId: item, qty: '40' }] });
      await dispatchTransfer(ctx, id);
      return id;
    });
    expect(await fx.run((ctx) => inTransitValue(ctx))).toBe('2600.00'); // 40 x 65 while in transit
    await fx.run((ctx) => receiveTransfer(ctx, trf, fx.today));

    expect(await balanceOf(fx, batchB)).toBe('10.000');
    expect(await onHand(fx, store2, item)).toBe('40.000');
    const child = await fx.run(({ trx }) => trx.selectFrom('batch').selectAll().where('parent_batch_id', '=', batchB).executeTakeFirstOrThrow());
    const parent = await batchById(fx, batchB);
    expect(child.unit_cost).toBe('65.0000');
    expect(child.batch_no).toBe(`${parent.batch_no}-1`);
    expect(child.received_date).toBe(parent.received_date);
    expect(child.store_id).toBe(store2);
    expect(await fx.run((ctx) => inTransitValue(ctx))).toBe('0.00');
    const after = await fx.run(async ({ trx }) => {
      const { rows } = await sql<{ v: string }>`
        SELECT sum(round(sb.qty_on_hand * b.unit_cost, 2))::text AS v FROM stock_balance sb JOIN batch b ON b.id = sb.batch_id
        WHERE sb.item_id = ${item}`.execute(trx);
      return rows[0]!.v;
    });
    expect(after).toBe('3200.00');
  });
});

describe('T3: foreign currency purchase with additional costs and payment', () => {
  it('values, allocation, landed cost, payable, partial payment', async () => {
    const oled = await fx.item('OLED');
    const charger = await fx.item('Charger');
    const p = await buy(
      {
        storeId: fx.t.storeId, date: fx.days(-1), currency: 'USD', rate: '158',
        lines: [{ itemId: oled, qty: '60', price: '8.50' }, { itemId: charger, qty: '100', price: '1.20' }],
        costs: [{ amount: '8000', kind: 'freight' }, { amount: '12000', kind: 'customs' }, { amount: '3000', kind: 'clearing' }],
      },
      { amount: '50000', method: 'bank_transfer' },
    );
    expect(p.goodsTotal).toBe('99540.00');
    expect(p.additionalCostTotal).toBe('23000.00');
    expect(p.lines.map((l) => l.allocatedAdditionalCost)).toEqual(['18619.05', '4380.95']);
    expect(p.lines.map((l) => l.landedUnitCost)).toEqual(['1653.3175', '233.4095']);
    expect(p.vendorPayableTotal).toBe('99540.00');
    expect(p.paidTotal).toBe('50000.00');
    expect(p.paymentStatus).toBe('partial');
    const stored = await fx.run(({ trx }) => trx.selectFrom('purchase_line').select(['line_total_base', 'unit_price_base']).where('purchase_id', '=', p.id).orderBy('line_no').execute());
    expect(stored).toEqual([
      { line_total_base: '80580.00', unit_price_base: '1343.0000' },
      { line_total_base: '18960.00', unit_price_base: '189.6000' },
    ]);
    // I10 for purchases: paid_total = Σ allocations
    const alloc = await fx.run(({ trx }) => trx.selectFrom('payment_allocation').select('amount').where('purchase_id', '=', p.id).execute());
    expect(alloc).toEqual([{ amount: '50000.00' }]);
  });

  it('extra cost payable to vendor raises the payable; manual split must add up', async () => {
    const i1 = await fx.item('M1');
    const i2 = await fx.item('M2');
    const p = await buy({
      storeId: fx.t.storeId, date: fx.days(-1),
      lines: [{ itemId: i1, qty: '10', price: '10' }, { itemId: i2, qty: '10', price: '10' }],
      costs: [{ amount: '30', method: 'manual', manual: ['30', '0'], toVendor: true }, { amount: '10', method: 'by_qty' }],
    });
    expect(p.vendorPayableTotal).toBe('230.00');
    expect(p.lines.map((l) => l.landedUnitCost)).toEqual(['13.5000', '10.5000']);
    const before = await footprint(fx);
    await expectStockError(
      buy({ storeId: fx.t.storeId, date: fx.days(-1), lines: [{ itemId: i1, qty: '1', price: '1' }, { itemId: i2, qty: '1', price: '1' }], costs: [{ amount: '30', method: 'manual', manual: ['10', '10'] }] }),
      'VALIDATION',
    );
    expect(await footprint(fx)).toEqual(before);
  });
});

describe('T4: purchase order progress', () => {
  async function makePo(oled: string, charger: string) {
    return fx.run(async ({ trx }) => {
      const { rows } = await sql<{ n: string }>`SELECT next_doc_number('PO') AS n`.execute(trx);
      const po = await trx
        .insertInto('purchase_order')
        .values({ tenant_id: fx.t.id, number: rows[0]!.n, vendor_id: fx.vendorId, order_date: fx.days(-5), status: 'sent' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const l1 = await trx.insertInto('purchase_order_line').values({ tenant_id: fx.t.id, order_id: po.id, item_id: oled, qty_ordered: '200', unit_price: '8.5', line_no: 1 }).returning('id').executeTakeFirstOrThrow();
      const l2 = await trx.insertInto('purchase_order_line').values({ tenant_id: fx.t.id, order_id: po.id, item_id: charger, qty_ordered: '300', unit_price: '1.2', line_no: 2 }).returning('id').executeTakeFirstOrThrow();
      return { id: po.id, l1: l1.id, l2: l2.id };
    });
  }
  const status = (id: string) => fx.run(async ({ trx }) => (await trx.selectFrom('purchase_order').select('status').where('id', '=', id).executeTakeFirstOrThrow()).status);
  const receive = (po: { id: string; l1: string; l2: string }, oled: string, charger: string, a: string, b: string) =>
    buy({ storeId: fx.t.storeId, date: fx.days(-1), orderId: po.id, lines: [{ itemId: oled, qty: a, price: '1343', orderLineId: po.l1 }, { itemId: charger, qty: b, price: '189.6', orderLineId: po.l2 }] });

  it('partially_received -> received', async () => {
    const [oled, charger] = [await fx.item('PO OLED'), await fx.item('PO Charger')];
    const po = await makePo(oled, charger);
    await receive(po, oled, charger, '60', '100');
    expect(await status(po.id)).toBe('partially_received');
    const got = await fx.run(({ trx }) => trx.selectFrom('purchase_order_line').select((eb) => eb.fn.sum<string>('qty_received').as('s')).where('order_id', '=', po.id).executeTakeFirstOrThrow());
    expect(got.s).toBe('160.000');
    await receive(po, oled, charger, '140', '200');
    expect(await status(po.id)).toBe('received');
    await expectStockError(receive(po, oled, charger, '1', '1'), 'INVALID_STATE'); // received PO takes no more
  });

  it('close remaining short -> closed, no stock change', async () => {
    const [oled, charger] = [await fx.item('PO2 OLED'), await fx.item('PO2 Charger')];
    const po = await makePo(oled, charger);
    await receive(po, oled, charger, '60', '100');
    const before = await footprint(fx);
    await fx.run((ctx) => closePurchaseOrder(ctx, po.id));
    expect(await status(po.id)).toBe('closed');
    const after = await footprint(fx);
    expect({ ...after, audits: before.audits }).toEqual(before);
  });
});

describe('T5, T12: failures leave nothing behind', () => {
  it('T5: sell 11 when 10 on hand -> INSUFFICIENT_STOCK, zero rows written', async () => {
    const item = await fx.item('T5');
    await buy({ storeId: fx.t.storeId, date: fx.days(-1), lines: [{ itemId: item, qty: '10', price: '5' }] });
    const before = await footprint(fx);
    const e = await expectStockError(sell({ storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, qty: '11', price: '9' }] }), 'INSUFFICIENT_STOCK');
    expect(e.details).toMatchObject({ itemId: item, requested: '11.000', available: '10.000' });
    expect(await footprint(fx)).toEqual(before);
  });

  it('T12: an exception after the FIFO loop rolls everything back, number not consumed', async () => {
    const item = await fx.item('T12');
    await buy({ storeId: fx.t.storeId, date: fx.days(-1), lines: [{ itemId: item, qty: '10', price: '5' }] });
    const before = await footprint(fx);
    await expect(
      fx.run(async (ctx) => {
        await postSale(ctx, await draftSale(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, qty: '4', price: '9' }] }));
        throw new Error('boom after FIFO');
      }),
    ).rejects.toThrow('boom after FIFO');
    expect(await footprint(fx)).toEqual(before);
    expect(await onHand(fx, fx.t.storeId, item)).toBe('10.000');
  });

  it('posting twice is refused (INVALID_STATE)', async () => {
    const item = await fx.item('Twice');
    const p = await buy({ storeId: fx.t.storeId, date: fx.days(-1), lines: [{ itemId: item, qty: '1', price: '1' }] });
    await expectStockError(fx.run((ctx) => postPurchase(ctx, p.id)), 'INVALID_STATE');
  });
});

describe('T6: concurrent sales on real Postgres', () => {
  it('forced overlap: second sale waits for the lock, then sees 0 left', async () => {
    const item = await fx.item('T6a');
    await buy({ storeId: fx.t.storeId, date: fx.days(-1), lines: [{ itemId: item, qty: '10', price: '5' }] });
    const first = withStockRetry(() =>
      fx.run(async (ctx) => {
        const r = await postSale(ctx, await draftSale(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, qty: '10', price: '9' }] }));
        await sql`SELECT pg_sleep(0.4)`.execute(ctx.trx); // hold the locks
        return r;
      }),
    );
    await new Promise((r) => setTimeout(r, 100));
    const second = sell({ storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, qty: '10', price: '9' }] });
    const [a, b] = await Promise.allSettled([first, second]);
    expect(a.status).toBe('fulfilled');
    expect(b.status).toBe('rejected');
    expect(((b as PromiseRejectedResult).reason as StockError).code).toBe('INSUFFICIENT_STOCK');
    expect(await onHand(fx, fx.t.storeId, item)).toBe('0.000');
  });

  it('free race, 5 rounds: exactly one of two wins each time, never negative', async () => {
    for (let round = 0; round < 5; round++) {
      const item = await fx.item(`T6b-${round}`);
      await buy({ storeId: fx.t.storeId, date: fx.days(-1), lines: [{ itemId: item, qty: '10', price: '5' }] });
      const res = await Promise.allSettled([1, 2].map(() => sell({ storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, qty: '10', price: '9' }] })));
      expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const lost = res.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect((lost.reason as StockError).code).toBe('INSUFFICIENT_STOCK');
      expect(await onHand(fx, fx.t.storeId, item)).toBe('0.000');
    }
    expect(await mismatches(fx)).toEqual([]);
  });
});

describe('T7: sale COGS and margin (Sale mockup numbers)', () => {
  it('COGS 31,980, revenue 41,850, margin 9,870', async () => {
    const oled = await fx.item('T7 OLED');
    const bat = await fx.item('T7 Battery');
    await fx.run(async (ctx) => {
      const a1 = await draftAdjustment(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.days(-3), reason: 'opening', lines: [{ itemId: oled, qtyDelta: '12', unitCost: '1420' }, { itemId: bat, qtyDelta: '10', unitCost: '290' }] });
      await postAdjustment(ctx, a1);
      const a2 = await draftAdjustment(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.days(-2), reason: 'opening', lines: [{ itemId: oled, qtyDelta: '30', unitCost: '1505' }] });
      await postAdjustment(ctx, a2);
    });
    const s = await sell({ storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: oled, qty: '20', price: '1890' }, { itemId: bat, qty: '10', price: '405' }] });
    expect(s.lines.map((l) => l.cogs)).toEqual(['29080.00', '2900.00']);
    expect(s.cogsTotal).toBe('31980.00');
    expect(s.grandTotal).toBe('41850.00');
    // I4: Σ sale_line_batch.qty = sale_line.qty
    const i4 = await fx.run(async ({ trx }) => (await sql`
      SELECT sl.id FROM sale_line sl LEFT JOIN sale_line_batch slb ON slb.sale_line_id = sl.id
      JOIN sale s ON s.id = sl.sale_id AND s.status = 'posted'
      GROUP BY sl.id, sl.qty HAVING coalesce(sum(slb.qty), 0) <> sl.qty`.execute(trx)).rows);
    expect(i4).toEqual([]);
  });
});

describe('T10: date rules', () => {
  it('8 days ago with window 7, on the lock date, and in the future are refused; nothing written', async () => {
    const item = await fx.item('T10');
    await buy({ storeId: fx.t.storeId, date: fx.days(-7), lines: [{ itemId: item, qty: '10', price: '5' }] }); // 7 days ago is allowed
    const before = await footprint(fx);
    const e = await expectStockError(sell({ storeId: fx.t.storeId, date: fx.days(-8), lines: [{ itemId: item, qty: '1', price: '9' }] }), 'DATE_NOT_ALLOWED');
    expect(e.details.reason).toBe('before_backdate_window');
    await fx.run(({ trx }) => trx.updateTable('tenant').set({ period_locked_until: fx.days(-2) }).where('id', '=', fx.t.id).execute());
    try {
      const e2 = await expectStockError(sell({ storeId: fx.t.storeId, date: fx.days(-2), lines: [{ itemId: item, qty: '1', price: '9' }] }), 'DATE_NOT_ALLOWED');
      expect(e2.details.reason).toBe('period_locked');
    } finally {
      await fx.run(({ trx }) => trx.updateTable('tenant').set({ period_locked_until: null }).where('id', '=', fx.t.id).execute());
    }
    const e3 = await expectStockError(sell({ storeId: fx.t.storeId, date: fx.days(1), lines: [{ itemId: item, qty: '1', price: '9' }] }), 'DATE_NOT_ALLOWED');
    expect(e3.details.reason).toBe('future_date');
    expect(await footprint(fx)).toEqual(before);
  });
});

describe('T11 + transfer cancel', () => {
  it('T11: 28 pcs from a 1,505 batch with 15/unit transfer cost -> child -1 at 1,520.00', async () => {
    const item = await fx.item('T11');
    const p = await buy({ storeId: fx.t.storeId, date: fx.days(-2), lines: [{ itemId: item, qty: '50', price: '1505' }] });
    await fx.run(async (ctx) => {
      const id = await draftTransfer(fx, ctx.trx, { from: fx.t.storeId, to: store2, date: fx.days(-1), extraCost: '420', lines: [{ itemId: item, qty: '28' }] });
      await dispatchTransfer(ctx, id);
      await receiveTransfer(ctx, id, fx.today);
    });
    const child = await fx.run(({ trx }) => trx.selectFrom('batch').selectAll().where('parent_batch_id', '=', p.lines[0]!.batchId).executeTakeFirstOrThrow());
    expect(child.batch_no).toBe(`${p.lines[0]!.batchNo}-1`);
    expect(child.qty_received).toBe('28.000');
    expect(child.unit_cost).toBe('1520.0000');
    expect(await onHand(fx, store2, item)).toBe('28.000');
  });

  it('cancel in transit returns stock to the original batches; transfer cost dropped', async () => {
    const item = await fx.item('Cancel');
    const p1 = await buy({ storeId: fx.t.storeId, date: fx.days(-3), lines: [{ itemId: item, qty: '5', price: '10' }] });
    const p2 = await buy({ storeId: fx.t.storeId, date: fx.days(-2), lines: [{ itemId: item, qty: '5', price: '12' }] });
    const id = await fx.run(async (ctx) => {
      const id = await draftTransfer(fx, ctx.trx, { from: fx.t.storeId, to: store2, date: fx.days(-1), extraCost: '70', lines: [{ itemId: item, qty: '7' }] });
      await dispatchTransfer(ctx, id);
      return id;
    });
    expect(await onHand(fx, fx.t.storeId, item)).toBe('3.000');
    await fx.run((ctx) => cancelTransfer(ctx, id));
    expect(await balanceOf(fx, p1.lines[0]!.batchId)).toBe('5.000');
    expect(await balanceOf(fx, p2.lines[0]!.batchId)).toBe('5.000');
    expect(await onHand(fx, store2, item)).toBe('0.000');
    const rev = await fx.run(({ trx }) => trx.selectFrom('stock_movement').select(['reverses_movement_id']).where('doc_id', '=', id).where('movement_type', '=', 'transfer_in').execute());
    expect(rev).toHaveLength(2);
    expect(rev.every((r) => r.reverses_movement_id !== null)).toBe(true);
    await expectStockError(fx.run((ctx) => receiveTransfer(ctx, id, fx.today)), 'INVALID_STATE');
  });
});

describe('T13 + adjustments', () => {
  it('T13: return 10 of a 100 batch (price 50, landed 55): stock -10 at 55, credit 500', async () => {
    const item = await fx.item('T13');
    const p = await buy({ storeId: fx.t.storeId, date: fx.days(-2), lines: [{ itemId: item, qty: '100', price: '50' }], costs: [{ amount: '500' }] });
    const r = await fx.run(async (ctx) => {
      const id = await draftPurchaseReturn(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, purchaseId: p.id, lines: [{ itemId: item, batchId: p.lines[0]!.batchId, qty: '10', purchaseLineId: p.lineIds[0] }] });
      return postPurchaseReturn(ctx, id);
    });
    expect(r.creditTotal).toBe('500.00');
    expect(await balanceOf(fx, p.lines[0]!.batchId)).toBe('90.000');
    const mv = await fx.run(({ trx }) => trx.selectFrom('stock_movement').select(['qty_delta', 'unit_cost']).where('doc_id', '=', r.id).executeTakeFirstOrThrow());
    expect(mv).toEqual({ qty_delta: '-10.000', unit_cost: '55.0000' });
    // more than the batch holds
    await expectStockError(
      fx.run(async (ctx) => postPurchaseReturn(ctx, await draftPurchaseReturn(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, batchId: p.lines[0]!.batchId, qty: '91' }] }))),
      'INSUFFICIENT_STOCK',
    );
  });

  it('adjustment: decrease from a named batch, FIFO decrease, increase creates a batch', async () => {
    const item = await fx.item('Adj');
    const p1 = await buy({ storeId: fx.t.storeId, date: fx.days(-3), lines: [{ itemId: item, qty: '5', price: '10' }] });
    const p2 = await buy({ storeId: fx.t.storeId, date: fx.days(-2), lines: [{ itemId: item, qty: '5', price: '20' }] });
    await fx.run(async (ctx) => {
      const id = await draftAdjustment(fx, ctx.trx, {
        storeId: fx.t.storeId, date: fx.today, reason: 'count',
        lines: [{ itemId: item, qtyDelta: '-2', batchId: p2.lines[0]!.batchId }, { itemId: item, qtyDelta: '-4' }, { itemId: item, qtyDelta: '3', unitCost: '15' }],
      });
      const r = await postAdjustment(ctx, id);
      expect(r.number).toMatch(/^ADJ-\d{4}$/);
    });
    expect(await balanceOf(fx, p2.lines[0]!.batchId)).toBe('3.000');
    expect(await balanceOf(fx, p1.lines[0]!.batchId)).toBe('1.000');
    expect(await onHand(fx, fx.t.storeId, item)).toBe('7.000');
    await expectStockError(
      fx.run(async (ctx) => postAdjustment(ctx, await draftAdjustment(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, reason: 'opening', lines: [{ itemId: item, qtyDelta: '-1' }] }))),
      'VALIDATION',
    );
  });
});

describe('T14: tenant isolation in the engine', () => {
  it("tenant B cannot use tenant A's batch, sale or transfer", async () => {
    const fxB = await makeFx(db, 2);
    try {
      const item = await fx.item('T14');
      const p = await buy({ storeId: fx.t.storeId, date: fx.days(-1), lines: [{ itemId: item, qty: '10', price: '5' }] });
      const aSale = await fx.run(async (ctx) => draftSale(fx, ctx.trx, { storeId: fx.t.storeId, date: fx.today, lines: [{ itemId: item, qty: '1', price: '9' }] }));
      const beforeA = await footprint(fx);

      // A's batch id in B's documents: rejected by the composite foreign keys.
      await expect(
        fxB.run(async (ctx) => draftPurchaseReturn(fxB, ctx.trx, { storeId: fxB.t.storeId, date: fxB.today, lines: [{ itemId: fxB.t.itemId, batchId: p.lines[0]!.batchId, qty: '1' }] })),
      ).rejects.toThrow(/foreign key/);
      await expect(
        fxB.run(async (ctx) => draftAdjustment(fxB, ctx.trx, { storeId: fxB.t.storeId, date: fxB.today, reason: 'count', lines: [{ itemId: fxB.t.itemId, qtyDelta: '-1', batchId: p.lines[0]!.batchId }] })),
      ).rejects.toThrow(/foreign key/);
      // A's document ids through B's engine calls: not found.
      await expectStockError(fxB.run((ctx) => postSale(ctx, aSale)), 'NOT_FOUND');
      await expectStockError(fxB.run((ctx) => postPurchase(ctx, p.id)), 'NOT_FOUND');
      // B's balances/movements never show A's rows.
      const seen = await fxB.run(({ trx }) => trx.selectFrom('stock_balance').select('batch_id').where('batch_id', '=', p.lines[0]!.batchId).execute());
      expect(seen).toEqual([]);
      expect(await footprint(fx)).toEqual(beforeA);
    } finally {
      await fxB.app.destroy();
      await fxB.platform.destroy();
    }
  });
});
