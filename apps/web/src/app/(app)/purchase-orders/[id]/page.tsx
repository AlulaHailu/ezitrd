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
import { t } from '@/lib/i18n';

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
  if (!isNew && !doc) return <div className="muted">{t('common.loading')}</div>;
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
    void act.run(saveDraft, null, t('purchaseOrders.doc.orderSaved'));
  }

  const send = () => act.run(saveDraft, step('send'), t('purchaseOrders.doc.orderMarkedAsSent'));

  async function cancel() {
    if (
      !order ||
      !(await ask({
        title: t('purchaseOrders.doc.cancelThisOrder'),
        message: t('purchaseOrders.doc.thisCannotBeUndone'),
        confirmLabel: t('purchaseOrders.doc.cancelOrder'),
        cancelLabel: t('purchaseOrders.doc.keepOrder'),
        danger: true,
      }))
    )
      return;
    void act.run(null, step('cancel'), t('purchaseOrders.doc.orderCancelled'));
  }

  const total = sum(lines.map((l) => preview(l.qty, l.unitPrice)));
  return (
    <form className="stack" onSubmit={submit}>
      <DocHead
        quiet={act.busy}
        back="/purchase-orders"
        backLabel={t('common.purchaseOrders')}
        title={
          order
            ? t('purchaseOrders.doc.purchaseOrder', { number: docNo(order.number) })
            : t('purchaseOrders.doc.newPurchaseOrder')
        }
        status={order?.status}
      >
        {order && (
          <a className="btn" href={`/purchase-orders/${order.id}/print`}>
            {t('common.print')}
          </a>
        )}
        {order?.status === 'sent' && can('purchases.create') && (
          <a className="btn" href={`/purchases/new?orderId=${order.id}`}>
            {t('purchaseOrders.doc.receiveGoods')}
          </a>
        )}
      </DocHead>
      <Alerts error={act.error || vendors.error || stores.error || itemsError} notice={act.notice} />
      <div className="card stack">
        <div className="row">
          <Field label={t('common.vendor')}>
            <select className="in" required value={vendorId} onChange={(e) => pickVendor(e.target.value)}>
              <option value="">{t('common.chooseVendor')}</option>
              {vendors.rows.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('purchaseOrders.doc.orderDate')} grow={false} width={160}>
            <DateInput
              label={t('purchaseOrders.doc.orderDate')}
              required
              value={orderDate}
              onChange={setOrderDate}
            />
          </Field>
          <Field label={t('purchaseOrders.doc.expectedDelivery')} grow={false} width={160}>
            <DateInput
              label={t('purchaseOrders.doc.expectedDelivery')}
              value={expected}
              onChange={setExpected}
            />
          </Field>
        </div>
        <div className="row">
          <Field label={t('purchaseOrders.doc.deliverToStore')}>
            <select className="in" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              <option value="">{t('purchaseOrders.doc.notDecided')}</option>
              {stores.rows.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('common.currency')} grow={false} width={110}>
            <input
              className="in"
              maxLength={3}
              value={currency}
              onChange={(e) => setCurrency(e.target.value.toUpperCase())}
            />
          </Field>
          {!etb && (
            <Field label={t('purchaseOrders.doc.exchangeRateToEtb')} grow={false} width={170}>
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
        <h2 className="h">{t('purchaseOrders.doc.itemsOrdered')}</h2>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('common.item')}</th>
                <th className="num">{t('common.quantity')}</th>
                <th className="num">{t('purchaseOrders.doc.unitPrice', { v: currency || '—' })}</th>
                <th className="num">{t('purchaseOrders.doc.value', { v: currency || '—' })}</th>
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
                      label={t('common.itemLine', { v: i + 1 })}
                      onChange={(itemId) => setLines(setAt(lines, i, { itemId }))}
                    />
                  </td>
                  <td>
                    <input
                      className="in"
                      aria-label={t('common.quantityLine', { v: i + 1 })}
                      inputMode="decimal"
                      required
                      value={l.qty}
                      onChange={(e) => setLines(setAt(lines, i, { qty: e.target.value }))}
                    />
                  </td>
                  <td>
                    <input
                      className="in"
                      aria-label={t('purchaseOrders.doc.unitPriceLine', { v: i + 1 })}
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
                        {t('common.remove')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              <tr>
                <td colSpan={3} className="num">
                  {t('common.total')}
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
            {t('common.addLine')}
          </button>
        </div>
        <Field label={t('common.note')}>
          <textarea className="in" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>

      <div className="row">
        <button className="btn primary" disabled={act.busy}>
          {t('common.save')}
        </button>
        {order?.status !== 'sent' && (
          <button type="button" className="btn" disabled={act.busy} onClick={() => void send()}>
            {t('purchaseOrders.doc.saveAndMarkAsSent')}
          </button>
        )}
        {order && (
          <button type="button" className="btn" disabled={act.busy} onClick={() => void cancel()}>
            {t('purchaseOrders.doc.cancelOrder')}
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
        title: t('purchaseOrders.doc.closeThisOrder'),
        message: t('purchaseOrders.doc.whatWasNotDeliveredWill'),
        confirmLabel: t('purchaseOrders.doc.closeOrder'),
        cancelLabel: t('purchaseOrders.doc.keepItOpen'),
      }))
    )
      return;
    await act.run(async () => {
      onChanged(
        (await api<{ order: Order }>(`/api/purchase-orders/${order.id}/close`, { method: 'POST' })).order,
      );
    }, t('purchaseOrders.doc.orderClosed'));
  }

  return (
    <div className="stack">
      <DocHead
        quiet={act.busy}
        back="/purchase-orders"
        backLabel={t('common.purchaseOrders')}
        title={t('purchaseOrders.doc.purchaseOrder', { number: docNo(order.number) })}
        status={order.status}
      >
        <a className="btn" href={`/purchase-orders/${order.id}/print`}>
          {t('common.print')}
        </a>
        {open && can('purchases.create') && (
          <a className="btn" href={`/purchases/new?orderId=${order.id}`}>
            {t('purchaseOrders.doc.receiveGoods')}
          </a>
        )}
        {open && can('orders.manage') && (
          <button className="btn" disabled={act.busy} onClick={() => void close()}>
            {t('purchaseOrders.doc.closeShort')}
          </button>
        )}
      </DocHead>
      <Alerts error={act.error} notice={act.notice} />
      <div className="card">
        <p style={{ margin: 0 }}>
          {t('purchaseOrders.doc.ordered', { name: order.vendor.name })} <DateText value={order.orderDate} />
          {order.expectedDeliveryDate && (
            <>
              {' '}
              {t('purchaseOrders.doc.expected')} <DateText value={order.expectedDeliveryDate} />
            </>
          )}
          {order.deliverToStore && t('purchaseOrders.doc.to', { name: order.deliverToStore.name })} ·{' '}
          {order.currency}
          {order.currency !== 'ETB' &&
            t('purchaseOrders.doc.at', { exchangeRate: fmtDec(order.exchangeRate) })}
        </p>
        {order.note && <p className="muted">{order.note}</p>}
      </div>
      <div className="card tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>{t('common.item')}</th>
              <th className="num">{t('purchaseOrders.doc.ordered2')}</th>
              <th className="num">{t('common.received')}</th>
              <th className="num">{t('purchaseOrders.doc.stillOpen')}</th>
              <th className="num">{t('purchaseOrders.doc.unitPrice2', { currency: order.currency })}</th>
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
