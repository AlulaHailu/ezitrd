// Phase 3 API acceptance: purchase orders -> purchases (landed cost, FX, payment) -> transfers -> adjustments
// -> purchase returns, stock views, posting dates (D-92), idempotency (D-95), cost visibility (D-100).
// The FIFO arithmetic itself is tested in packages/stock-engine; here we test the HTTP layer around it.
import { sql } from '@ezitrd/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addUser,
  call,
  newTenant,
  startTestApp,
  type Session,
  type TestEnv,
  type TestTenant,
} from './helpers';

let env: TestEnv;
let T: TestTenant;
let keeper: Session; // storekeeper: purchases + stock, no cost visibility, no payments
let today: string;
let daysAgo: (n: number) => string;
const ids = {} as Record<'main' | 'branch' | 'vendor' | 'oled' | 'charger' | 'cat' | 'pcs', string>;

type Method = 'GET' | 'POST' | 'PATCH';
const api = (
  method: Method,
  url: string,
  body?: unknown,
  token = T.admin.token,
  headers?: Record<string, string>,
) => call(env.app, { method, url, host: T.host, token, body, headers });
async function ok(method: Method, url: string, body?: unknown, token?: string) {
  const res = await api(method, url, body, token);
  if (res.statusCode >= 300) throw new Error(`${method} ${url} -> ${res.statusCode} ${res.body}`);
  return res.json();
}
async function onHand(itemId: string, storeId: string): Promise<string> {
  const rows = (await ok('GET', `/api/stock/on-hand?storeId=${storeId}&includeZero=true&q=`)).rows as {
    item: { id: string };
    qty: string;
  }[];
  return rows.find((r) => r.item.id === itemId)?.qty ?? 'missing';
}
async function count(table: string): Promise<number> {
  const { rows } = await sql<{
    n: number;
  }>`SELECT count(*)::int AS n FROM ${sql.table(table)} WHERE tenant_id = ${T.id}`.execute(env.platform);
  return rows[0]!.n;
}

beforeAll(async () => {
  env = await startTestApp({ appPoolMax: 6 });
  T = await newTenant(env);
  keeper = await addUser(env, T, 'storekeeper');
  const { rows } = await sql<{ today: string }>`
    SELECT (now() AT TIME ZONE timezone)::date::text AS today FROM tenant WHERE id = ${T.id}`.execute(
    env.platform,
  );
  today = rows[0]!.today;
  daysAgo = (n: number) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - n);
    return d.toISOString().slice(0, 10);
  };
  ids.main = (await ok('GET', '/api/stores')).stores[0].id;
  ids.branch = (await ok('POST', '/api/stores', { code: 'BR', name: 'Branch' })).store.id;
  ids.pcs = (await ok('GET', '/api/units')).units[0].id;
  ids.cat = (await ok('POST', '/api/categories', { name: 'Screens' })).category.id;
  ids.vendor = (await ok('POST', '/api/vendors', { name: 'Shenzhen Parts' })).vendor.id;
  const item = async (sku: string, name: string) =>
    (await ok('POST', '/api/items', { sku, name, categoryId: ids.cat, baseUomId: ids.pcs })).item.id;
  ids.oled = await item('OLED-1', 'OLED screen');
  ids.charger = await item('CHG-1', 'Charger');
}, 120_000);
afterAll(async () => env?.close());

describe('purchase order -> purchase with landed cost and payment', () => {
  let orderId: string;
  let purchaseId: string;

  it('creates and sends a PO (no stock effect)', async () => {
    const o = (
      await ok('POST', '/api/purchase-orders', {
        vendorId: ids.vendor,
        orderDate: today,
        lines: [
          { itemId: ids.oled, qty: '100', unitPrice: '1000' },
          { itemId: ids.charger, qty: '50', unitPrice: '200' },
        ],
      })
    ).order;
    expect(o.number).toMatch(/^PO-/);
    expect(o.status).toBe('draft');
    orderId = o.id;
    expect((await ok('POST', `/api/purchase-orders/${orderId}/send`)).order.status).toBe('sent');
    expect(await onHand(ids.oled, ids.main)).toBe('0.000');
  });

  it('receives part of the PO with freight split by value, pays part, and fills batches', async () => {
    const order = (await ok('GET', `/api/purchase-orders/${orderId}`)).order;
    const p = (
      await ok('POST', '/api/purchases', {
        vendorId: ids.vendor,
        storeId: ids.main,
        purchaseDate: today,
        orderId,
        lines: [
          { itemId: ids.oled, qty: '60', unitPrice: '1000', orderLineId: order.lines[0].id },
          { itemId: ids.charger, qty: '50', unitPrice: '200', orderLineId: order.lines[1].id },
        ],
        costs: [{ kind: 'freight', amount: '7000', method: 'by_value', payableToVendor: false }],
      })
    ).purchase;
    purchaseId = p.id;
    expect(p.status).toBe('draft');
    expect(p.number).toBeNull();
    expect(p.goodsTotal).toBe('70000.00');
    expect(p.dueDate).toBe(today); // vendor terms 0 days

    const posted = (
      await ok('POST', `/api/purchases/${purchaseId}/post`, { payment: { amount: '20000', method: 'cash' } })
    ).purchase;
    expect(posted.status).toBe('posted');
    expect(posted.number).toMatch(/^PUR-/);
    expect(posted.vendorPayableTotal).toBe('70000.00');
    expect(posted.paidTotal).toBe('20000.00');
    expect(posted.paymentStatus).toBe('partial');
    // 7000 freight by value: 60000/70000 -> 6000 to OLED (100/unit), 1000 to chargers (20/unit)
    expect(posted.lines.map((l: { landedUnitCost: string }) => l.landedUnitCost)).toEqual([
      '1100.0000',
      '220.0000',
    ]);
    expect(posted.lines[0].batch.batchNo).toBeTruthy();

    expect(await onHand(ids.oled, ids.main)).toBe('60.000');
    const po = (await ok('GET', `/api/purchase-orders/${orderId}`)).order;
    expect(po.status).toBe('partially_received');
    expect(po.lines[0].qtyRemaining).toBe('40.000');
  });

  it('a posted purchase cannot be edited or posted again', async () => {
    expect((await api('PATCH', `/api/purchases/${purchaseId}`, { note: 'x' })).statusCode).toBe(409);
    const again = await api('POST', `/api/purchases/${purchaseId}/post`, {});
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('INVALID_STATE');
  });

  it('closes the rest of the PO short', async () => {
    expect((await ok('POST', `/api/purchase-orders/${orderId}/close`)).order.status).toBe('closed');
  });

  it('foreign currency: USD price x rate, freight in ETB', async () => {
    const p = (
      await ok('POST', '/api/purchases', {
        vendorId: ids.vendor,
        storeId: ids.branch,
        purchaseDate: today,
        currency: 'USD',
        exchangeRate: '56.5',
        lines: [{ itemId: ids.oled, qty: '10', unitPrice: '20' }],
        costs: [{ kind: 'customs', amount: '1130', method: 'by_qty', payableToVendor: false }],
      })
    ).purchase;
    const posted = (await ok('POST', `/api/purchases/${p.id}/post`)).purchase;
    expect(posted.goodsTotal).toBe('11300.00');
    expect(posted.lines[0].landedUnitCost).toBe('1243.0000'); // 20 x 56.5 + 1130 / 10
  });

  it('ETB with a rate other than 1 is refused', async () => {
    const res = await api('POST', '/api/purchases', {
      vendorId: ids.vendor,
      storeId: ids.main,
      purchaseDate: today,
      exchangeRate: '2',
      lines: [{ itemId: ids.oled, qty: '1', unitPrice: '1' }],
    });
    expect(res.statusCode).toBe(400);
  });

  it('manual split must add up to the cost before posting (D-93)', async () => {
    const p = (
      await ok('POST', '/api/purchases', {
        vendorId: ids.vendor,
        storeId: ids.main,
        purchaseDate: today,
        lines: [
          { itemId: ids.oled, qty: '1', unitPrice: '100' },
          { itemId: ids.charger, qty: '1', unitPrice: '100' },
        ],
        costs: [{ kind: 'other', amount: '50', method: 'manual', manualAmounts: ['10', '30'] }],
      })
    ).purchase;
    expect(p.costs[0].manualAmounts).toEqual(['10.00', '30.00']);
    const res = await api('POST', `/api/purchases/${p.id}/post`, {});
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION');
    // fix the split, then post
    await ok('PATCH', `/api/purchases/${p.id}`, {
      costs: [{ kind: 'other', amount: '50', method: 'manual', manualAmounts: ['20', '30'] }],
    });
    const posted = (await ok('POST', `/api/purchases/${p.id}/post`)).purchase;
    expect(posted.lines.map((l: { landedUnitCost: string }) => l.landedUnitCost)).toEqual([
      '120.0000',
      '130.0000',
    ]);
  });

  it('a manual split with the wrong number of amounts is refused when saved', async () => {
    const res = await api('POST', '/api/purchases', {
      vendorId: ids.vendor,
      storeId: ids.main,
      purchaseDate: today,
      lines: [{ itemId: ids.oled, qty: '1', unitPrice: '100' }],
      costs: [{ kind: 'other', amount: '50', method: 'manual', manualAmounts: ['25', '25'] }],
    });
    expect(res.statusCode).toBe(400);
  });

  it('a draft can be discarded; it then cannot be posted', async () => {
    const p = (
      await ok('POST', '/api/purchases', {
        vendorId: ids.vendor,
        storeId: ids.main,
        purchaseDate: today,
        lines: [{ itemId: ids.oled, qty: '1', unitPrice: '1' }],
      })
    ).purchase;
    expect((await ok('POST', `/api/purchases/${p.id}/discard`)).purchase.status).toBe('cancelled');
    expect((await api('POST', `/api/purchases/${p.id}/post`, {})).statusCode).toBe(409);
  });
});

describe('transfers', () => {
  it('dispatch moves stock out; receive brings it in at the branch', async () => {
    const before = await onHand(ids.oled, ids.branch);
    const t = (
      await ok('POST', '/api/transfers', {
        fromStoreId: ids.main,
        toStoreId: ids.branch,
        transferDate: today,
        extraCost: '100',
        lines: [{ itemId: ids.oled, qty: '10' }],
      })
    ).transfer;
    expect(t.number).toMatch(/^TRF-/);
    const d = (await ok('POST', `/api/transfers/${t.id}/dispatch`)).transfer;
    expect(d.status).toBe('in_transit');
    expect(d.lines[0].batches).toHaveLength(1);
    expect(await onHand(ids.oled, ids.main)).toBe('51.000'); // 60 + 1 (manual-split purchase) - 10
    const v = await ok('GET', '/api/stock/valuation');
    expect(v.inTransit).toBe('11100.00'); // 10 x 1100 + 100 transfer extra cost
    const r = (await ok('POST', `/api/transfers/${t.id}/receive`, { receivedDate: today })).transfer;
    expect(r.status).toBe('received');
    expect(await onHand(ids.oled, ids.branch)).toBe((Number(before) + 10).toFixed(3));
  });

  it('cancelling an in-transit transfer puts the stock back', async () => {
    const t = (
      await ok('POST', '/api/transfers', {
        fromStoreId: ids.main,
        toStoreId: ids.branch,
        transferDate: today,
        lines: [{ itemId: ids.charger, qty: '5' }],
      })
    ).transfer;
    await ok('POST', `/api/transfers/${t.id}/dispatch`);
    expect(await onHand(ids.charger, ids.main)).toBe('46.000');
    expect((await ok('POST', `/api/transfers/${t.id}/cancel`)).transfer.status).toBe('cancelled');
    expect(await onHand(ids.charger, ids.main)).toBe('51.000');
  });

  it('same store on both ends is refused', async () => {
    const res = await api('POST', '/api/transfers', {
      fromStoreId: ids.main,
      toStoreId: ids.main,
      transferDate: today,
      lines: [{ itemId: ids.oled, qty: '1' }],
    });
    expect(res.statusCode).toBe(400);
  });

  it('dispatching more than on hand -> 409 INSUFFICIENT_STOCK and nothing changes', async () => {
    const t = (
      await ok('POST', '/api/transfers', {
        fromStoreId: ids.main,
        toStoreId: ids.branch,
        transferDate: today,
        lines: [{ itemId: ids.oled, qty: '100000' }],
      })
    ).transfer;
    const movements = await count('stock_movement');
    const res = await api('POST', `/api/transfers/${t.id}/dispatch`, {});
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('INSUFFICIENT_STOCK');
    expect(await count('stock_movement')).toBe(movements);
    expect((await ok('GET', `/api/transfers/${t.id}`)).transfer.status).toBe('draft');
  });
});

describe('adjustments and opening stock', () => {
  it('opening stock needs a unit cost; posting creates stock and a gapless ADJ number', async () => {
    const bad = await api('POST', '/api/adjustments', {
      storeId: ids.main,
      adjustmentDate: today,
      reason: 'opening',
      lines: [{ itemId: ids.charger, qtyDelta: '5' }],
    });
    expect(bad.statusCode).toBe(400);
    const a = (
      await ok('POST', '/api/adjustments', {
        storeId: ids.main,
        adjustmentDate: today,
        reason: 'opening',
        lines: [{ itemId: ids.charger, qtyDelta: '5', unitCost: '150' }],
      })
    ).adjustment;
    const posted = (await ok('POST', `/api/adjustments/${a.id}/post`)).adjustment;
    expect(posted.number).toMatch(/^ADJ-/);
    expect(await onHand(ids.charger, ids.main)).toBe('56.000');
  });

  it('count down by 6 takes stock oldest first', async () => {
    const a = (
      await ok('POST', '/api/adjustments', {
        storeId: ids.main,
        adjustmentDate: today,
        reason: 'count',
        lines: [{ itemId: ids.charger, qtyDelta: '-6' }],
      })
    ).adjustment;
    await ok('POST', `/api/adjustments/${a.id}/post`);
    expect(await onHand(ids.charger, ids.main)).toBe('50.000');
  });

  it('two concurrent adjustments for the last units: one posts, the other gets 409', async () => {
    const make = async () =>
      (
        await ok('POST', '/api/adjustments', {
          storeId: ids.main,
          adjustmentDate: today,
          reason: 'loss',
          lines: [{ itemId: ids.charger, qtyDelta: '-30' }],
        })
      ).adjustment.id;
    const [a, b] = [await make(), await make()];
    const res = await Promise.all([a, b].map((id) => api('POST', `/api/adjustments/${id}/post`, {})));
    expect(res.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await onHand(ids.charger, ids.main)).toBe('20.000');
    const { rows } = await sql`SELECT * FROM v_stock_balance_mismatch WHERE tenant_id = ${T.id}`.execute(
      env.platform,
    );
    expect(rows).toEqual([]);
  });
});

describe('purchase returns', () => {
  it('defaults the batch from the purchase line and the credit to qty x purchase price (D-94)', async () => {
    const purchases = (await ok('GET', '/api/purchases?status=posted&limit=500')).purchases as {
      id: string;
      store: { id: string };
    }[];
    const first = purchases.filter((p) => p.store.id === ids.main).at(-1)!; // oldest posted in Main: PUR with OLED 60
    const p = (await ok('GET', `/api/purchases/${first.id}`)).purchase;
    const r = (
      await ok('POST', '/api/purchase-returns', {
        vendorId: ids.vendor,
        storeId: ids.main,
        returnDate: today,
        purchaseId: p.id,
        lines: [{ itemId: ids.oled, qty: '2', purchaseLineId: p.lines[0].id }],
      })
    ).purchaseReturn;
    expect(r.lines[0].batch.id).toBe(p.lines[0].batch.id);
    const posted = (await ok('POST', `/api/purchase-returns/${r.id}/post`)).purchaseReturn;
    expect(posted.number).toMatch(/^PRT?-|^PR/);
    expect(posted.creditTotal).toBe('2000.00'); // 2 x 1000 (goods price, not landed 1100)
  });

  it('a batch from another store is refused', async () => {
    const batches = (await ok('GET', `/api/stock/batches?itemId=${ids.oled}&storeId=${ids.branch}`)).batches;
    const res = await api('POST', '/api/purchase-returns', {
      vendorId: ids.vendor,
      storeId: ids.main,
      returnDate: today,
      lines: [{ itemId: ids.oled, qty: '1', batchId: batches[0].id }],
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('posting dates (D-92)', () => {
  const draftAdj = async (date: string) =>
    (
      await ok('POST', '/api/adjustments', {
        storeId: ids.main,
        adjustmentDate: date,
        reason: 'other',
        lines: [{ itemId: ids.oled, qtyDelta: '1', unitCost: '1' }],
      })
    ).adjustment.id;

  it('a future date is refused with 422 future_date', async () => {
    const tomorrow = daysAgo(-1);
    const res = await api('POST', `/api/adjustments/${await draftAdj(tomorrow)}/post`, {});
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.reason).toBe('future_date');
  });

  it('older than the backdate window is refused until an Admin widens it', async () => {
    const id = await draftAdj(daysAgo(30));
    const res = await api('POST', `/api/adjustments/${id}/post`, {});
    expect(res.json().error.details.reason).toBe('before_backdate_window');
    expect((await ok('PATCH', '/api/settings/stock', { backdateWindowDays: 60 })).backdateWindowDays).toBe(
      60,
    );
    expect((await api('POST', `/api/adjustments/${id}/post`, {})).statusCode).toBe(200);
    await ok('PATCH', '/api/settings/stock', { backdateWindowDays: 7 });
  });

  it('a locked period refuses postings on or before the lock date', async () => {
    await ok('PATCH', '/api/settings/stock', { periodLockedUntil: today });
    const res = await api('POST', `/api/adjustments/${await draftAdj(today)}/post`, {});
    expect(res.json().error.details.reason).toBe('period_locked');
    await ok('PATCH', '/api/settings/stock', { periodLockedUntil: null });
  });

  it('only settings.manage may change stock settings', async () => {
    expect(
      (await api('PATCH', '/api/settings/stock', { backdateWindowDays: 365 }, keeper.token)).statusCode,
    ).toBe(403);
  });
});

describe('Idempotency-Key (D-95)', () => {
  const draft = async () =>
    (
      await ok('POST', '/api/adjustments', {
        storeId: ids.main,
        adjustmentDate: today,
        reason: 'other',
        lines: [{ itemId: ids.oled, qtyDelta: '1', unitCost: '1' }],
      })
    ).adjustment.id;

  it('the same key twice replays the first response and posts once', async () => {
    const id = await draft();
    const h = { 'idempotency-key': `post-${id}` };
    const first = await api('POST', `/api/adjustments/${id}/post`, {}, T.admin.token, h);
    const second = await api('POST', `/api/adjustments/${id}/post`, {}, T.admin.token, h);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(second.json()).toEqual(first.json());
  });

  it('two identical requests at the same moment: one posting, both get the same answer', async () => {
    const id = await draft();
    const h = { 'idempotency-key': `race-${id}` };
    const movements = await count('stock_movement');
    const res = await Promise.all(
      [1, 2].map(() => api('POST', `/api/adjustments/${id}/post`, {}, T.admin.token, h)),
    );
    expect(res.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(res[0]!.json()).toEqual(res[1]!.json());
    expect(await count('stock_movement')).toBe(movements + 1);
  });

  it('a create with the same key creates one document', async () => {
    const body = {
      vendorId: ids.vendor,
      orderDate: today,
      lines: [{ itemId: ids.oled, qty: '1', unitPrice: '1' }],
    };
    const h = { 'idempotency-key': 'create-po-once-123' };
    const before = await count('purchase_order');
    const a = await api('POST', '/api/purchase-orders', body, T.admin.token, h);
    const b = await api('POST', '/api/purchase-orders', body, T.admin.token, h);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(b.json().order.id).toBe(a.json().order.id);
    expect(await count('purchase_order')).toBe(before + 1);
  });

  it('the same key with a different body -> 422; a too-short key -> 400', async () => {
    const h = { 'idempotency-key': 'create-po-once-123' };
    const res = await api(
      'POST',
      '/api/purchase-orders',
      { vendorId: ids.vendor, orderDate: today, lines: [{ itemId: ids.oled, qty: '2', unitPrice: '1' }] },
      T.admin.token,
      h,
    );
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(
      (await api('POST', '/api/purchase-orders', {}, T.admin.token, { 'idempotency-key': 'short' }))
        .statusCode,
    ).toBe(400);
  });

  it('keys are per user: another user with the same key is not replayed', async () => {
    const id = await draft();
    const h = { 'idempotency-key': `post-${id}` };
    // admin never used this key; storekeeper posts with it, then admin uses it on another request
    expect((await api('POST', `/api/adjustments/${id}/post`, {}, keeper.token, h)).statusCode).toBe(200);
    const other = await api('POST', `/api/adjustments/${id}/post`, {}, T.admin.token, h);
    expect(other.headers['idempotent-replay']).toBeUndefined();
    expect(other.statusCode).toBe(409); // already posted
  });
});

describe('on hand for chosen items (sale lines show stock left, D-146)', () => {
  it('itemIds limits the rows to those items; a bad id list is refused', async () => {
    const rows = (
      await ok('GET', `/api/stock/on-hand?storeId=${ids.main}&includeZero=true&itemIds=${ids.oled}`)
    ).rows as { item: { id: string } }[];
    expect(rows.length).toBe(1);
    expect(rows[0]!.item.id).toBe(ids.oled);
    expect((await api('GET', '/api/stock/on-hand?itemIds=not-a-uuid')).statusCode).toBe(400);
  });
});

describe('cost visibility (D-100) and payment permission', () => {
  it('storekeeper sees quantities but no landed cost, batch cost or stock value', async () => {
    const list = (await ok('GET', '/api/purchases?status=posted', undefined, keeper.token)).purchases;
    const p = (await ok('GET', `/api/purchases/${list[0].id}`, undefined, keeper.token)).purchase;
    expect(p.lines[0]).not.toHaveProperty('landedUnitCost');
    expect(p.lines[0]).not.toHaveProperty('allocatedAdditionalCost');
    const rows = (await ok('GET', `/api/stock/on-hand?storeId=${ids.main}`, undefined, keeper.token)).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]).not.toHaveProperty('value');
    const batches = (await ok('GET', `/api/stock/batches?itemId=${ids.oled}`, undefined, keeper.token))
      .batches;
    expect(batches[0]).not.toHaveProperty('unitCost');
    const moves = (await ok('GET', `/api/stock/movements?itemId=${ids.oled}`, undefined, keeper.token))
      .movements;
    expect(moves[0]).not.toHaveProperty('unitCost');
    expect((await api('GET', '/api/stock/valuation', undefined, keeper.token)).statusCode).toBe(403);
  });

  it('storekeeper can post a purchase but not record a payment with it', async () => {
    const p = (
      await ok(
        'POST',
        '/api/purchases',
        {
          vendorId: ids.vendor,
          storeId: ids.main,
          purchaseDate: today,
          lines: [{ itemId: ids.oled, qty: '1', unitPrice: '1' }],
        },
        keeper.token,
      )
    ).purchase;
    const res = await api(
      'POST',
      `/api/purchases/${p.id}/post`,
      { payment: { amount: '1', method: 'cash' } },
      keeper.token,
    );
    expect(res.statusCode).toBe(400);
    expect((await api('POST', `/api/purchases/${p.id}/post`, {}, keeper.token)).statusCode).toBe(200);
  });

  it('movement ledger shows document numbers', async () => {
    const moves = (await ok('GET', `/api/stock/movements?itemId=${ids.oled}&storeId=${ids.main}`))
      .movements as {
      doc: { type: string; number: string | null };
    }[];
    expect(moves.some((m) => m.doc.type === 'purchase' && m.doc.number?.startsWith('PUR-'))).toBe(true);
    expect(moves.some((m) => m.doc.type === 'transfer' && m.doc.number?.startsWith('TRF-'))).toBe(true);
  });
});

describe('cancelling posted documents (D-106...D-108)', () => {
  const buyNow = async (qty: string, body: Record<string, unknown> = {}) => {
    const p = (
      await ok('POST', '/api/purchases', {
        vendorId: ids.vendor,
        storeId: ids.main,
        purchaseDate: today,
        lines: [{ itemId: ids.charger, qty, unitPrice: '100' }],
      })
    ).purchase;
    return (await ok('POST', `/api/purchases/${p.id}/post`, body)).purchase;
  };

  it('purchase: reason required, storekeeper refused, Admin cancels; stock back, number kept, who/why shown', async () => {
    const before = await onHand(ids.charger, ids.main);
    const p = await buyNow('7');
    expect((await api('POST', `/api/purchases/${p.id}/cancel`, {})).statusCode).toBe(400);
    expect((await api('POST', `/api/purchases/${p.id}/cancel`, { reason: '  ' })).statusCode).toBe(400);
    expect(
      (await api('POST', `/api/purchases/${p.id}/cancel`, { reason: 'x' }, keeper.token)).statusCode,
    ).toBe(403);
    const res = (await ok('POST', `/api/purchases/${p.id}/cancel`, { reason: 'Typed the wrong quantity' }))
      .purchase;
    expect(res).toMatchObject({ status: 'cancelled', number: p.number });
    expect(res.cancellation).toMatchObject({ reason: 'Typed the wrong quantity' });
    expect(res.cancellation.by).not.toBe('');
    expect(await onHand(ids.charger, ids.main)).toBe(before);
    const again = await api('POST', `/api/purchases/${p.id}/cancel`, { reason: 'again' });
    expect(again.statusCode).toBe(409);
  });

  it('purchase with a payment -> 409 has_payment; used stock -> 409 stock_used; nothing changes', async () => {
    const paid = await buyNow('2', { payment: { amount: '50', method: 'cash' } });
    const r1 = await api('POST', `/api/purchases/${paid.id}/cancel`, { reason: 'x' });
    expect(r1.statusCode).toBe(409);
    expect(JSON.stringify(r1.json())).toContain('has_payment');

    const p = await buyNow('3');
    const before = await onHand(ids.charger, ids.branch);
    const t = (
      await ok('POST', '/api/transfers', {
        fromStoreId: ids.main,
        toStoreId: ids.branch,
        transferDate: today,
        lines: [{ itemId: ids.charger, qty: '1' }],
      })
    ).transfer;
    await ok('POST', `/api/transfers/${t.id}/dispatch`);
    // FIFO took the oldest charger batch, not necessarily this purchase: use the whole stock to be sure.
    const left = await onHand(ids.charger, ids.main);
    const a = (
      await ok('POST', '/api/adjustments', {
        storeId: ids.main,
        adjustmentDate: today,
        reason: 'loss',
        lines: [{ itemId: ids.charger, qtyDelta: `-${left}` }],
      })
    ).adjustment;
    await ok('POST', `/api/adjustments/${a.id}/post`);
    const r2 = await api('POST', `/api/purchases/${p.id}/cancel`, { reason: 'x' });
    expect(r2.statusCode).toBe(409);
    expect(JSON.stringify(r2.json())).toContain('stock_used');
    expect((await ok('GET', `/api/purchases/${p.id}`)).purchase.status).toBe('posted');

    // cancelling the loss puts everything back; the storekeeper may do that (stock.adjust)
    const back = (
      await ok('POST', `/api/adjustments/${a.id}/cancel`, { reason: 'found in the back room' }, keeper.token)
    ).adjustment;
    expect(back).toMatchObject({ status: 'cancelled', cancellation: { reason: 'found in the back room' } });
    expect(await onHand(ids.charger, ids.main)).toBe(left);
    await ok('POST', `/api/transfers/${t.id}/cancel`);
    expect(await onHand(ids.charger, ids.branch)).toBe(before);
  });

  it('purchase return: cancel puts goods back; a draft cannot be cancelled this way (only discarded)', async () => {
    const p = await buyNow('4');
    const r = (
      await ok('POST', '/api/purchase-returns', {
        vendorId: ids.vendor,
        storeId: ids.main,
        returnDate: today,
        purchaseId: p.id,
        lines: [{ itemId: ids.charger, qty: '4', purchaseLineId: p.lines[0].id }],
      })
    ).purchaseReturn;
    expect((await api('POST', `/api/purchase-returns/${r.id}/cancel`, { reason: 'x' })).statusCode).toBe(409);
    await ok('POST', `/api/purchase-returns/${r.id}/post`);
    const before = await onHand(ids.charger, ids.main);
    const c = (await ok('POST', `/api/purchase-returns/${r.id}/cancel`, { reason: 'vendor refused it' }))
      .purchaseReturn;
    expect(c.status).toBe('cancelled');
    expect(Number(await onHand(ids.charger, ids.main)) - Number(before)).toBe(4);
    // the movement ledger shows both the return and its reversal
    const moves = (await ok('GET', `/api/stock/movements?itemId=${ids.charger}`)).movements as {
      docId?: string;
      doc?: { id: string };
    }[];
    expect(moves.filter((m) => (m.doc?.id ?? m.docId) === r.id)).toHaveLength(2);
  });
});
