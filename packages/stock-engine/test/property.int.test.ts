// Property tests (docs/04): random sequences of purchases, sales, transfers, returns and adjustments must keep
// the invariants I1, I2 (v_stock_balance_mismatch empty), I4, I5, I10 and match an in-memory model of on-hand.
// Seeded PRNG: a failure prints the seed and step, so it can be replayed exactly.
import { afterAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { sql } from '@ezitrd/db';
import { D, qty, type Dec } from '@ezitrd/shared';
import {
  cancelAdjustment, cancelPurchase, cancelPurchaseReturn, cancelTransfer, dispatchTransfer, postAdjustment, postPurchase, postPurchaseReturn, postSale, receiveTransfer,
  StockError, withStockRetry,
} from '../src';
import { draftAdjustment, draftPurchase, draftPurchaseReturn, draftSale, draftTransfer, makeFx, type Fx } from './fixtures';

const db = inject('testDb');
const STEPS = 120;
const SEEDS = [11, 2024, 777];

function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fxs: Fx[] = [];
afterAll(async () => {
  for (const f of fxs) {
    await f.app.destroy();
    await f.platform.destroy();
  }
});

async function checkInvariants(fx: Fx, model: Map<string, Dec>, where: string) {
  const r = await fx.run(async ({ trx }) => {
    const q = async (text: ReturnType<typeof sql>) => (await text.execute(trx)).rows;
    return {
      mismatch: await q(sql`SELECT * FROM v_stock_balance_mismatch`),
      // I4: every posted sale line is fully covered by its batch slices
      i4: await q(sql`SELECT sl.id FROM sale_line sl JOIN sale s ON s.id = sl.sale_id AND s.status = 'posted'
                     LEFT JOIN sale_line_batch b ON b.sale_line_id = sl.id GROUP BY sl.id, sl.qty HAVING coalesce(sum(b.qty),0) <> sl.qty`),
      // I5: Σ allocated additional cost = Σ additional cost, per posted purchase, to the cent
      i5: await q(sql`SELECT p.id FROM purchase p WHERE p.status = 'posted'
                     AND p.additional_cost_total <> (SELECT coalesce(sum(allocated_additional_cost),0) FROM purchase_line WHERE purchase_id = p.id)`),
      // I10 (purchases): paid_total = Σ allocations
      i10: await q(sql`SELECT p.id FROM purchase p WHERE p.status = 'posted'
                      AND p.paid_total <> (SELECT coalesce(sum(amount),0) FROM payment_allocation WHERE purchase_id = p.id)`),
      // every movement is valued at its batch's cost; every balance sits in its batch's store
      cost: await q(sql`SELECT m.id FROM stock_movement m JOIN batch b ON b.id = m.batch_id
                       WHERE m.unit_cost <> b.unit_cost OR m.store_id <> b.store_id`),
      // children keep FIFO age and never get cheaper than the parent
      child: await q(sql`SELECT c.id FROM batch c JOIN batch p ON p.id = c.parent_batch_id
                        WHERE c.received_date <> p.received_date OR c.unit_cost < p.unit_cost`),
      onHand: await q(sql`SELECT store_id, item_id, sum(qty_on_hand)::text AS q FROM stock_balance GROUP BY store_id, item_id`),
    };
  });
  const ctx = { where };
  expect({ ...ctx, v: r.mismatch }).toEqual({ ...ctx, v: [] });
  expect({ ...ctx, v: r.i4 }).toEqual({ ...ctx, v: [] });
  expect({ ...ctx, v: r.i5 }).toEqual({ ...ctx, v: [] });
  expect({ ...ctx, v: r.i10 }).toEqual({ ...ctx, v: [] });
  expect({ ...ctx, v: r.cost }).toEqual({ ...ctx, v: [] });
  expect({ ...ctx, v: r.child }).toEqual({ ...ctx, v: [] });
  const db = new Map((r.onHand as { store_id: string; item_id: string; q: string }[]).map((x) => [`${x.store_id}|${x.item_id}`, qty(x.q)]));
  for (const [k, v] of model) expect({ ...ctx, k, q: db.get(k) ?? '0.000' }).toEqual({ ...ctx, k, q: qty(v) });
}

describe('property: random stock sequences keep the invariants', () => {
  for (const seed of SEEDS) {
    it(`seed ${seed}`, { timeout: 240_000 }, async () => {
      const fx = await makeFx(db, 2);
      fxs.push(fx);
      const rnd = prng(seed);
      const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;
      const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
      const amount = (lo: number, hi: number) => (int(lo * 100, hi * 100) / 100).toFixed(2);
      const quantity = () => (rnd() < 0.2 ? `${int(1, 9)}.${int(1, 999)}` : String(int(1, 20)));

      const stores = [fx.t.storeId, await fx.store(`P${seed}`)];
      const items = [await fx.item('P1'), await fx.item('P2'), await fx.item('P3')];
      const model = new Map<string, Dec>();
      const key = (s: string, i: string) => `${s}|${i}`;
      model.set(`${fx.t.storeId}|${fx.t.itemId}`, new D(10)); // the seeded fixture batch (SEED-0001, 10 pcs)
      const get = (s: string, i: string) => model.get(key(s, i)) ?? new D(0);
      const add = (s: string, i: string, q: string | Dec) => model.set(key(s, i), get(s, i).plus(q));

      // Run one engine operation; the expected refusal (INSUFFICIENT_STOCK, or INVALID_STATE for a cancel) is
      // acceptable only when the model predicts it.
      async function attempt(expectOk: boolean, step: string, fn: () => Promise<unknown>, refusal = 'INSUFFICIENT_STOCK'): Promise<boolean> {
        try {
          await withStockRetry(fn);
        } catch (e) {
          if (e instanceof StockError && e.code === refusal && !expectOk) return false;
          throw new Error(`seed ${seed} ${step}: unexpected error ${String((e as Error).message)} ${JSON.stringify((e as StockError).details ?? {})}`, { cause: e });
        }
        if (!expectOk) throw new Error(`seed ${seed} ${step}: expected ${refusal} but it succeeded`);
        return true;
      }

      for (let step = 0; step < STEPS; step++) {
        const op = pick(['purchase', 'purchase', 'sale', 'sale', 'transfer', 'adjust', 'return', 'cancel']);
        const date = fx.days(-int(0, 6));
        const where = `step ${step} ${op}`;
        const store = pick(stores);

        if (op === 'purchase') {
          const lines = [...new Set([pick(items), pick(items)])].map((itemId) => ({ itemId, qty: quantity(), price: amount(1, 200) }));
          const costs = rnd() < 0.5 ? [{ amount: amount(0, 300), method: pick(['by_value', 'by_qty'] as const), toVendor: rnd() < 0.3 }] : [];
          await attempt(true, where, () =>
            fx.run(async (ctx) => {
              const { id } = await draftPurchase(fx, ctx.trx, { storeId: store, date, rate: rnd() < 0.3 ? '157.4321' : '1', lines, costs });
              const pay = rnd() < 0.3 ? { amount: '1.00', method: 'cash' as const } : undefined;
              return postPurchase(ctx, id, { payment: pay });
            }),
          );
          for (const l of lines) add(store, l.itemId, l.qty);
        } else if (op === 'sale') {
          const lines = [pick(items), pick(items)].map((itemId) => ({ itemId, qty: quantity(), price: amount(1, 300) }));
          const need = new Map<string, Dec>();
          for (const l of lines) need.set(l.itemId, (need.get(l.itemId) ?? new D(0)).plus(l.qty));
          const ok = [...need].every(([i, q]) => get(store, i).greaterThanOrEqualTo(q));
          const done = await attempt(ok, where, () => fx.run(async (ctx) => postSale(ctx, await draftSale(fx, ctx.trx, { storeId: store, date, lines }))));
          if (done) for (const l of lines) add(store, l.itemId, new D(l.qty).negated());
        } else if (op === 'transfer') {
          const to = stores.find((s) => s !== store)!;
          const itemId = pick(items);
          const q = quantity();
          const ok = get(store, itemId).greaterThanOrEqualTo(q);
          const then = pick(['receive', 'receive', 'cancel', 'leave']);
          const done = await attempt(ok, where, () =>
            fx.run(async (ctx) => {
              const id = await draftTransfer(fx, ctx.trx, { from: store, to, date, extraCost: rnd() < 0.5 ? amount(0, 100) : '0', lines: [{ itemId, qty: q }] });
              await dispatchTransfer(ctx, id);
              if (then === 'receive') await receiveTransfer(ctx, id, fx.today);
              if (then === 'cancel') await cancelTransfer(ctx, id);
            }),
          );
          if (done && then !== 'cancel') add(store, itemId, new D(q).negated());
          if (done && then === 'receive') add(to, itemId, q);
        } else if (op === 'adjust') {
          const itemId = pick(items);
          const q = quantity();
          const up = rnd() < 0.5;
          const ok = up || get(store, itemId).greaterThanOrEqualTo(q);
          const done = await attempt(ok, where, () =>
            fx.run(async (ctx) =>
              postAdjustment(
                ctx,
                await draftAdjustment(fx, ctx.trx, {
                  storeId: store, date, reason: up ? 'count' : 'damage',
                  lines: [{ itemId, qtyDelta: up ? q : `-${q}`, unitCost: up ? amount(1, 150) : undefined }],
                }),
              ),
            ),
          );
          if (done) add(store, itemId, up ? q : new D(q).negated());
        } else if (op === 'cancel') {
          // Cancel a random posted purchase / adjustment / return. Predicted refusal: a payment on the purchase, or
          // a batch it created no longer holds the full quantity in that store (D-106, D-107).
          const docs = await fx.run(async ({ trx }) =>
            (await sql<{ t: string; id: string; paid: string }>`
              SELECT 'purchase' AS t, id, paid_total::text AS paid FROM purchase WHERE status = 'posted'
              UNION ALL SELECT 'adjustment', id, '0' FROM stock_adjustment WHERE status = 'posted'
              UNION ALL SELECT 'purchase_return', id, '0' FROM purchase_return WHERE status = 'posted'
              ORDER BY 1, 2`.execute(trx)).rows,
          );
          if (docs.length === 0) continue;
          const d = pick(docs);
          const mv = await fx.run(async ({ trx }) =>
            (await sql<{ store_id: string; item_id: string; qty_delta: string; on_hand: string | null }>`
              SELECT m.store_id, m.item_id, m.qty_delta::text, sb.qty_on_hand::text AS on_hand
              FROM stock_movement m
              LEFT JOIN stock_balance sb ON sb.store_id = m.store_id AND sb.batch_id = m.batch_id
              WHERE m.doc_type = ${d.t} AND m.doc_id = ${d.id} AND m.reverses_movement_id IS NULL`.execute(trx)).rows,
          );
          const ok = new D(d.paid).isZero() && mv.every((m) => new D(m.qty_delta).isNegative() || new D(m.on_hand ?? '0').greaterThanOrEqualTo(m.qty_delta));
          const cancel = d.t === 'purchase' ? cancelPurchase : d.t === 'adjustment' ? cancelAdjustment : cancelPurchaseReturn;
          const done = await attempt(ok, `${where} ${d.t}`, () => fx.run((ctx) => cancel(ctx, d.id, `property ${step}`)), 'INVALID_STATE');
          if (done) for (const m of mv) add(m.store_id, m.item_id, new D(m.qty_delta).negated());
        } else {
          const bal = await fx.run(({ trx }) =>
            trx.selectFrom('stock_balance').select(['batch_id', 'item_id', 'qty_on_hand']).where('store_id', '=', store).where('qty_on_hand', '>', '0').orderBy('batch_id').execute(),
          );
          if (bal.length === 0) continue;
          const b = pick(bal);
          const over = rnd() < 0.2;
          const q = over ? qty(new D(b.qty_on_hand).plus('0.001')) : qty(new D(b.qty_on_hand).times(rnd()).toDecimalPlaces(3, D.ROUND_DOWN).plus('0.001').clampedTo('0.001', b.qty_on_hand));
          const done = await attempt(!over, where, () =>
            fx.run(async (ctx) => postPurchaseReturn(ctx, await draftPurchaseReturn(fx, ctx.trx, { storeId: store, date, lines: [{ itemId: b.item_id, batchId: b.batch_id, qty: q }] }))),
          );
          if (done) add(store, b.item_id, new D(q).negated());
        }

        if (step % 10 === 9) await checkInvariants(fx, model, `seed ${seed} ${where}`);
      }
      await checkInvariants(fx, model, `seed ${seed} end`);
      // the run must really have exercised every operation (not skipped them all as insufficient)
      const kinds = await fx.run(async ({ trx }) => (await sql<{ t: string }>`SELECT DISTINCT movement_type AS t FROM stock_movement WHERE doc_type <> 'adjustment' OR movement_type <> 'opening'`.execute(trx)).rows.map((r) => r.t).sort());
      expect(kinds).toEqual(expect.arrayContaining(['adjustment_in', 'adjustment_out', 'purchase_in', 'purchase_return_out', 'sale_out', 'transfer_in', 'transfer_out']));
      const cancelled = await fx.run(async ({ trx }) => (await sql<{ n: string }>`SELECT count(DISTINCT doc_id)::text AS n FROM stock_movement WHERE reverses_movement_id IS NOT NULL AND doc_type <> 'transfer'`.execute(trx)).rows[0]!.n);
      expect(Number(cancelled), `seed ${seed}: posted documents cancelled`).toBeGreaterThan(0);
    });
  }
});
