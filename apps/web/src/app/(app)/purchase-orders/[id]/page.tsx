'use client';
// One purchase order: create (/purchase-orders/new), edit while draft or sent, send, cancel, close short,
// and "Receive goods" which opens a new purchase filled from what is still open on this order.
// Orders have no stock effect (CLAUDE.md); only a posted purchase adds stock.
import { use, useState, type FormEvent } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import {
  DocHead,
  docNo,
  ItemSelect,
  preview,
  removeAt,
  setAt,
  sum,
  today,
  useDoc,
  useDocFlow,
  useItems,
  useStores,
  useVendors,
  type ItemRef,
  type Named,
} from '@/lib/docs';
import { useSession } from '@/lib/session';
import { Alerts, Field, fmtDec, fmtMoney, trimDec, useAction } from '@/lib/ui';
import { DateInput, DateText } from '@/lib/dates';
import { useConfirm } from '@/lib/confirm';

interface Order {
  id: string;
  number: string | null;
  status: string;
  vendor: Named;
  orderDate: string;
  expectedDeliveryDate: string | null;
  deliverToStore: Named | null;
  currency: string;
  exchangeRate: string;
  note: string | null;
  lines: {
    id: string;
    item: ItemRef;
    qtyOrdered: string;
    qtyReceived: string;
    qtyRemaining: string;
    unitPrice: string;
  }[];
}

interface Line {
  itemId: string;
  qty: string;
  unitPrice: string;
  current?: ItemRef;
}

const EDITABLE = ['draft', 'sent'];

export default function PurchaseOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const isNew = id === 'new';
  const { can } = useSession();
  const manage = can('orders.manage');
  const { doc, setDoc, loadError } = useDoc<Order>(isNew ? null : `/api/purchase-orders/${id}`, (b) => {
    return (b as { order: Order }).order;
  });
  if (!can('orders.view')) return <NoAccess />;
  if (loadError) return <Alerts error={loadError} notice="" />;
  if (!isNew && !doc) return <div className="muted">Loading…</div>;
  if (isNew && !manage) return <NoAccess />;
  const editable = manage && (isNew || EDITABLE.includes(doc!.status));
  return editable ? (
    <OrderForm key={doc?.id ?? 'new'} order={doc} onSaved={setDoc} />
  ) : (
    <OrderView order={doc!} onChanged={setDoc} />
  );
}

function OrderForm({ order, onSaved }: { order: Order | null; onSaved(o: Order): void }) {
  const ask = useConfirm();
  const { can } = useSession();
  const act = useDocFlow<Order>('/purchase-orders', order, onSaved, (o) => EDITABLE.includes(o.status));
  const vendors = useVendors();
  const stores = useStores();
  const { items, error: itemsError } = useItems();
  const [vendorId, setVendorId] = useState(order?.vendor.id ?? '');
  const [orderDate, setOrderDate] = useState(order?.orderDate ?? today());
  const [expected, setExpected] = useState(order?.expectedDeliveryDate ?? '');
  const [storeId, setStoreId] = useState(order?.deliverToStore?.id ?? '');
  const [currency, setCurrency] = useState(order?.currency ?? 'ETB');
  const [rate, setRate] = useState(order ? trimDec(order.exchangeRate) : '1');
  const [note, setNote] = useState(order?.note ?? '');
  const [lines, setLines] = useState<Line[]>(
    order?.lines.map((l) => ({
      itemId: l.item.id,
      qty: trimDec(l.qtyOrdered),
      unitPrice: trimDec(l.unitPrice, 2),
      current: l.item,
    })) ?? [{ itemId: '', qty: '', unitPrice: '' }],
  );
  const etb = currency === 'ETB';

  function pickVendor(vid: string) {
    setVendorId(vid);
    const v = vendors.rows.find((x) => x.id === vid);
    if (v && !order) {
      setCurrency(v.defaultCurrency);
      if (v.defaultCurrency === 'ETB') setRate('1');
    }
  }

  const body = () => ({
    vendorId,
    orderDate,
    expectedDeliveryDate: expected || null,
    deliverToStoreId: storeId || null,
    currency,
    exchangeRate: etb ? '1' : rate.trim(),
    note,
    lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty.trim(), unitPrice: l.unitPrice.trim() })),
  });

  const saveDraft = async () =>
    order
      ? (await api<{ order: Order }>(`/api/purchase-orders/${order.id}`, { method: 'PATCH', body: body() }))
          .order
      : (await api<{ order: Order }>('/api/purchase-orders', { method: 'POST', body: body() })).order;
  const step = (action: string, payload?: unknown) => async (d: Order) =>
    (await api<{ order: Order }>(`/api/purchase-orders/${d.id}/${action}`, { method: 'POST', body: payload }))
      .order;

  function submit(e: FormEvent) {
    e.preventDefault();
    void act.run(saveDraft, null, 'Order saved.');
  }

  const send = () => act.run(saveDraft, step('send'), 'Order marked as sent.');

  async function cancel() {
    if (
      !order ||
      !(await ask({
        title: 'Cancel this order?',
        message: 'This cannot be undone.',
        confirmLabel: 'Cancel order',
        cancelLabel: 'Keep order',
        danger: true,
      }))
    )
      return;
    void act.run(null, step('cancel'), 'Order cancelled.');
  }

  const total = sum(lines.map((l) => preview(l.qty, l.unitPrice)));
  return (
    <form className="stack" onSubmit={submit}>
      <DocHead
        quiet={act.busy}
        back="/purchase-orders"
        backLabel="Purchase orders"
        title={order ? `Purchase order ${docNo(order.number)}` : 'New purchase order'}
        status={order?.status}
      >
        {order && (
          <a className="btn" href={`/purchase-orders/${order.id}/print`}>
            Print
          </a>
        )}
        {order?.status === 'sent' && can('purchases.create') && (
          <a className="btn" href={`/purchases/new?orderId=${order.id}`}>
            Receive goods
          </a>
        )}
      </DocHead>
      <Alerts error={act.error || vendors.error || stores.error || itemsError} notice={act.notice} />
      <div className="card stack">
        <div className="row">
          <Field label="Vendor">
            <select className="in" required value={vendorId} onChange={(e) => pickVendor(e.target.value)}>
              <option value="">Choose vendor…</option>
              {vendors.rows.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Order date" grow={false} width={160}>
            <DateInput label="Order date" required value={orderDate} onChange={setOrderDate} />
          </Field>
          <Field label="Expected delivery" grow={false} width={160}>
            <DateInput label="Expected delivery" value={expected} onChange={setExpected} />
          </Field>
        </div>
        <div className="row">
          <Field label="Deliver to store">
            <select className="in" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              <option value="">Not decided</option>
              {stores.rows.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Currency" grow={false} width={110}>
            <input
              className="in"
              maxLength={3}
              value={currency}
              onChange={(e) => setCurrency(e.target.value.toUpperCase())}
            />
          </Field>
          {!etb && (
            <Field label="Exchange rate to ETB" grow={false} width={170}>
              <input
                className="in"
                inputMode="decimal"
                required
                value={rate}
                onChange={(e) => setRate(e.target.value)}
              />
            </Field>
          )}
        </div>
      </div>

      <div className="card stack">
        <h2 className="h">Items ordered</h2>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Item</th>
                <th className="num">Quantity</th>
                <th className="num">Unit price ({currency || '—'})</th>
                <th className="num">Value ({currency || '—'})</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td style={{ minWidth: 260 }}>
                    <ItemSelect
                      items={items}
                      value={l.itemId}
                      current={l.current}
                      label={`Item, line ${i + 1}`}
                      onChange={(itemId) => setLines(setAt(lines, i, { itemId }))}
                    />
                  </td>
                  <td>
                    <input
                      className="in"
                      aria-label={`Quantity, line ${i + 1}`}
                      inputMode="decimal"
                      required
                      value={l.qty}
                      onChange={(e) => setLines(setAt(lines, i, { qty: e.target.value }))}
                    />
                  </td>
                  <td>
                    <input
                      className="in"
                      aria-label={`Unit price, line ${i + 1}`}
                      inputMode="decimal"
                      required
                      value={l.unitPrice}
                      onChange={(e) => setLines(setAt(lines, i, { unitPrice: e.target.value }))}
                    />
                  </td>
                  <td className="num">{fmtMoney(preview(l.qty, l.unitPrice))}</td>
                  <td>
                    {lines.length > 1 && (
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => setLines(removeAt(lines, i))}
                      >
                        Remove
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              <tr>
                <td colSpan={3} className="num">
                  Total
                </td>
                <td className="num">
                  <b>{fmtMoney(total)}</b>
                </td>
                <td />
              </tr>
            </tbody>
          </table>
        </div>
        <div>
          <button
            type="button"
            className="btn small"
            onClick={() => setLines([...lines, { itemId: '', qty: '', unitPrice: '' }])}
          >
            Add line
          </button>
        </div>
        <Field label="Note">
          <textarea className="in" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>

      <div className="row">
        <button className="btn primary" disabled={act.busy}>
          Save
        </button>
        {order?.status !== 'sent' && (
          <button type="button" className="btn" disabled={act.busy} onClick={() => void send()}>
            Save and mark as sent
          </button>
        )}
        {order && (
          <button type="button" className="btn" disabled={act.busy} onClick={() => void cancel()}>
            Cancel order
          </button>
        )}
      </div>
    </form>
  );
}

function OrderView({ order, onChanged }: { order: Order; onChanged(o: Order): void }) {
  const ask = useConfirm();
  const { can } = useSession();
  const act = useAction();
  const open = order.status === 'partially_received';

  async function close() {
    if (
      !(await ask({
        title: 'Close this order?',
        message: 'What was not delivered will no longer be expected.',
        confirmLabel: 'Close order',
        cancelLabel: 'Keep it open',
      }))
    )
      return;
    await act.run(async () => {
      onChanged(
        (await api<{ order: Order }>(`/api/purchase-orders/${order.id}/close`, { method: 'POST' })).order,
      );
    }, 'Order closed.');
  }

  return (
    <div className="stack">
      <DocHead
        quiet={act.busy}
        back="/purchase-orders"
        backLabel="Purchase orders"
        title={`Purchase order ${docNo(order.number)}`}
        status={order.status}
      >
        <a className="btn" href={`/purchase-orders/${order.id}/print`}>
          Print
        </a>
        {open && can('purchases.create') && (
          <a className="btn" href={`/purchases/new?orderId=${order.id}`}>
            Receive goods
          </a>
        )}
        {open && can('orders.manage') && (
          <button className="btn" disabled={act.busy} onClick={() => void close()}>
            Close short
          </button>
        )}
      </DocHead>
      <Alerts error={act.error} notice={act.notice} />
      <div className="card">
        <p style={{ margin: 0 }}>
          {order.vendor.name} · ordered <DateText value={order.orderDate} />
          {order.expectedDeliveryDate && (
            <>
              {' '}
              · expected <DateText value={order.expectedDeliveryDate} />
            </>
          )}
          {order.deliverToStore && ` · to ${order.deliverToStore.name}`} · {order.currency}
          {order.currency !== 'ETB' && ` at ${fmtDec(order.exchangeRate)}`}
        </p>
        {order.note && <p className="muted">{order.note}</p>}
      </div>
      <div className="card tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">Ordered</th>
              <th className="num">Received</th>
              <th className="num">Still open</th>
              <th className="num">Unit price ({order.currency})</th>
            </tr>
          </thead>
          <tbody>
            {order.lines.map((l) => (
              <tr key={l.id}>
                <td>
                  {l.item.sku} — {l.item.name}
                </td>
                <td className="num">{l.qtyOrdered}</td>
                <td className="num">{l.qtyReceived}</td>
                <td className="num">{l.qtyRemaining}</td>
                <td className="num">{fmtDec(l.unitPrice, 2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
