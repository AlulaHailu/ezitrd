'use client';
// One purchase (goods received). Draft: vendor, store, dates, currency, lines, additional costs (freight,
// customs, ...) shared by value, by quantity or by a manual split (D-93). "Post" saves, then posts: one batch per
// line at landed cost, stock in, payable to the vendor, optional payment. Posted purchases are read-only.
// /purchases/new?orderId=<po> starts from what is still open on that purchase order.
import { ADDITIONAL_COST_KINDS, dec, PAYMENT_METHODS } from '@ezitrd/shared';
import { use, useEffect, useState, type FormEvent } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import {
  CancelledNote,
  CancelPosted,
  DocHead,
  type Cancellation,
  docNo,
  ItemSelect,
  preview,
  removeAt,
  setAt,
  StatusPill,
  sum,
  today,
  useDoc,
  useDocFlow,
  useItems,
  useStores,
  useTaxRates,
  PAYMENT_METHOD_LABEL,
  useVendors,
  type ItemRef,
  type Named,
} from '@/lib/docs';
import { useSession } from '@/lib/session';
import { Alerts, errorText, Field, fmtDec, fmtMoney, trimDec } from '@/lib/ui';
import { DateInput, DateText } from '@/lib/dates';
import { WithholdingCard, type WithholdingInfo } from '@/lib/withholding';
import { DISCARD_DRAFT, useConfirm } from '@/lib/confirm';
import { t } from '@/lib/i18n';

interface Purchase {
  id: string;
  number: string | null;
  status: string;
  cancellation: Cancellation | null;
  vendor: Named;
  store: Named;
  order: { id: string; number: string | null } | null;
  purchaseDate: string;
  dueDate: string | null;
  vendorInvoiceNo: string | null;
  currency: string;
  exchangeRate: string;
  note: string | null;
  goodsTotal: string;
  additionalCostTotal: string;
  vendorPayableTotal: string;
  paidTotal: string;
  paymentStatus: string;
  taxTotal: string;
  creditedTotal: string;
  outstanding: string;
  taxLines: { kind: string; ratePct: string; base: string; tax: string }[];
  payments: {
    id: string;
    number: string;
    date: string;
    method: string;
    reference: string | null;
    status: string;
    amount: string;
  }[];
  withholding?: WithholdingInfo | null;
  lines: {
    id: string;
    item: ItemRef;
    qty: string;
    unitPrice: string;
    taxRate: { id: string; name: string; ratePct: string } | null;
    taxAmount: string;
    lineTotalBase: string;
    orderLineId: string | null;
    batch: { id: string; batchNo: string } | null;
    allocatedAdditionalCost?: string;
    landedUnitCost?: string;
  }[];
  costs: {
    id: string;
    kind: string;
    description: string | null;
    amount: string;
    method: string;
    payableToVendor: boolean;
    manualAmounts: string[] | null;
  }[];
}

interface OrderForPurchase {
  id: string;
  number: string | null;
  vendor: Named;
  deliverToStore: Named | null;
  currency: string;
  exchangeRate: string;
  lines: { id: string; item: ItemRef; qtyRemaining: string; unitPrice: string }[];
}

interface Line {
  itemId: string;
  qty: string;
  unitPrice: string;
  orderLineId: string | null;
  /** Tax on only: '' = the item's rate (decided by the server), 'none' = no tax, else a tax rate id. */
  taxRateId: string;
  current?: ItemRef;
}
interface Cost {
  kind: string;
  description: string;
  amount: string;
  method: string;
  payableToVendor: boolean;
  manualAmounts: string[];
}

const KIND_LABEL = (): Record<string, string> => ({
  freight: t('purchases.doc.freight'),
  customs: t('purchases.doc.customsDuty'),
  clearing: t('purchases.doc.clearing'),
  insurance: t('purchases.doc.insurance'),
  other: t('common.other'),
});
const METHOD_LABEL = (): Record<string, string> => ({
  by_value: t('purchases.doc.byValue'),
  by_qty: t('purchases.doc.byQuantity'),
  manual: t('purchases.doc.manualSplit'),
});
const PAY_LABEL = (): Record<string, string> => ({
  cash: t('common.cash'),
  bank_transfer: t('purchases.doc.bankTransfer'),
  mobile_money: t('purchases.doc.mobileMoney'),
  cheque: t('purchases.doc.cheque'),
  other: t('common.other'),
});

export default function PurchasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const isNew = id === 'new';
  const { can } = useSession();
  const create = can('purchases.create');
  const { doc, setDoc, reload, loadError } = useDoc<Purchase>(
    isNew ? null : `/api/purchases/${id}`,
    (b) => (b as { purchase: Purchase }).purchase,
  );
  if (!can('purchases.view')) return <NoAccess />;
  if (loadError) return <Alerts error={loadError} notice="" />;
  if (!isNew && !doc) return <div className="muted">{t('common.loading')}</div>;
  if (isNew && !create) return <NoAccess />;
  return create && (isNew || doc!.status === 'draft') ? (
    <PurchaseForm key={doc?.id ?? 'new'} purchase={doc} onSaved={setDoc} />
  ) : (
    <PurchaseView p={doc!} onChanged={setDoc} onReload={() => void reload()} />
  );
}

const blankLine = (): Line => ({ itemId: '', qty: '', unitPrice: '', orderLineId: null, taxRateId: '' });

function PurchaseForm({ purchase, onSaved }: { purchase: Purchase | null; onSaved(p: Purchase): void }) {
  const ask = useConfirm();
  const { can } = useSession();
  const canPay = can('payments.record');
  const act = useDocFlow<Purchase>('/purchases', purchase, onSaved);
  const vendors = useVendors();
  const stores = useStores();
  const { items, error: itemsError } = useItems();
  const tax = useTaxRates();
  const [orderId, setOrderId] = useState<string | null>(purchase?.order?.id ?? null);
  const [orderNo, setOrderNo] = useState<string | null>(purchase?.order?.number ?? null);
  const [vendorId, setVendorId] = useState(purchase?.vendor.id ?? '');
  const [storeId, setStoreId] = useState(purchase?.store.id ?? '');
  const [date, setDate] = useState(purchase?.purchaseDate ?? today());
  const [dueDate, setDueDate] = useState(purchase?.dueDate ?? '');
  const [invoiceNo, setInvoiceNo] = useState(purchase?.vendorInvoiceNo ?? '');
  const [currency, setCurrency] = useState(purchase?.currency ?? 'ETB');
  const [rate, setRate] = useState(purchase ? trimDec(purchase.exchangeRate) : '1');
  const [note, setNote] = useState(purchase?.note ?? '');
  const [lines, setLines] = useState<Line[]>(
    purchase?.lines.map((l) => ({
      itemId: l.item.id,
      qty: trimDec(l.qty),
      unitPrice: trimDec(l.unitPrice, 2),
      orderLineId: l.orderLineId,
      taxRateId: l.taxRate?.id ?? 'none',
      current: l.item,
    })) ?? [blankLine()],
  );
  const [costs, setCosts] = useState<Cost[]>(
    purchase?.costs.map((c) => ({
      kind: c.kind,
      description: c.description ?? '',
      amount: c.amount,
      method: c.method,
      payableToVendor: c.payableToVendor,
      manualAmounts: c.manualAmounts ?? [],
    })) ?? [],
  );
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('cash');
  const [payRef, setPayRef] = useState('');
  const etb = currency === 'ETB';
  const rateNow = etb ? '1' : rate;

  // New purchase from a purchase order: copy vendor, store, currency and the open quantities.
  useEffect(() => {
    if (purchase) return;
    const oid = new URLSearchParams(window.location.search).get('orderId');
    if (!oid) return;
    api<{ order: OrderForPurchase }>(`/api/purchase-orders/${oid}`)
      .then(({ order }) => {
        setOrderId(order.id);
        setOrderNo(order.number);
        setVendorId(order.vendor.id);
        if (order.deliverToStore) setStoreId(order.deliverToStore.id);
        setCurrency(order.currency);
        setRate(trimDec(order.exchangeRate));
        const open = order.lines.filter((l) => dec(l.qtyRemaining).gt(0));
        setLines(
          open.map((l) => ({
            itemId: l.item.id,
            qty: trimDec(l.qtyRemaining),
            unitPrice: trimDec(l.unitPrice, 2),
            orderLineId: l.id,
            taxRateId: '',
            current: l.item,
          })),
        );
      })
      .catch((e) => act.setError(errorText(e)));
    // runs once, when the page opens
  }, []);

  function pickVendor(vid: string) {
    setVendorId(vid);
    const v = vendors.rows.find((x) => x.id === vid);
    if (v && !purchase && !orderId) {
      setCurrency(v.defaultCurrency);
      if (v.defaultCurrency === 'ETB') setRate('1');
    }
  }

  // Lines and manual amounts move together: removing line i removes amount i of every manual split.
  function removeLine(i: number) {
    setLines(removeAt(lines, i));
    setCosts(costs.map((c) => ({ ...c, manualAmounts: removeAt(c.manualAmounts, i) })));
  }

  const body = () => ({
    vendorId,
    storeId,
    purchaseDate: date,
    dueDate: dueDate || null,
    vendorInvoiceNo: invoiceNo,
    currency,
    exchangeRate: rateNow.trim(),
    orderId,
    note,
    lines: lines.map((l) => ({
      itemId: l.itemId,
      qty: l.qty.trim(),
      unitPrice: l.unitPrice.trim(),
      orderLineId: l.orderLineId,
      ...(tax.taxEnabled && l.taxRateId !== ''
        ? { taxRateId: l.taxRateId === 'none' ? null : l.taxRateId }
        : {}),
    })),
    costs: costs.map((c) => ({
      kind: c.kind,
      description: c.description,
      amount: c.amount.trim(),
      method: c.method,
      payableToVendor: c.payableToVendor,
      ...(c.method === 'manual'
        ? { manualAmounts: lines.map((_, i) => (c.manualAmounts[i] ?? '').trim() || '0') }
        : {}),
    })),
  });

  const saveDraft = async () =>
    purchase
      ? (
          await api<{ purchase: Purchase }>(`/api/purchases/${purchase.id}`, {
            method: 'PATCH',
            body: body(),
          })
        ).purchase
      : (await api<{ purchase: Purchase }>('/api/purchases', { method: 'POST', body: body() })).purchase;
  const step = (action: string, payload?: unknown) => async (d: Purchase) =>
    (await api<{ purchase: Purchase }>(`/api/purchases/${d.id}/${action}`, { method: 'POST', body: payload }))
      .purchase;

  function submit(e: FormEvent) {
    e.preventDefault();
    void act.run(saveDraft, null, t('common.draftSaved'));
  }

  function post() {
    const payment =
      canPay && payAmount.trim()
        ? { amount: payAmount.trim(), method: payMethod, reference: payRef }
        : undefined;
    void act.run(saveDraft, step('post', { payment }), t('purchases.doc.purchasePostedStockIsIn'));
  }

  async function discard() {
    if (!purchase || !(await ask(DISCARD_DRAFT()))) return;
    void act.run(null, step('discard'), t('common.draftDiscarded'));
  }

  const goods = sum(lines.map((l) => preview(l.qty, l.unitPrice, rateNow)));
  const extra = sum(costs.map((c) => c.amount));
  return (
    <form className="stack" onSubmit={submit}>
      <DocHead
        quiet={act.busy}
        back="/purchases"
        backLabel={t('common.purchases')}
        title={
          purchase
            ? t('purchases.doc.purchase', { number: docNo(purchase.number) })
            : t('purchases.doc.newPurchase')
        }
        status={purchase?.status}
      />
      {orderId && (
        <p className="sub">{t('purchases.doc.receivingGoodsFromOrder', { orderNo: docNo(orderNo) })}</p>
      )}
      <Alerts error={act.error || vendors.error || stores.error || itemsError} notice={act.notice} />

      <div className="card stack">
        <div className="row">
          <Field label={t('common.vendor')} required>
            <select
              className="in"
              required
              value={vendorId}
              disabled={!!orderId}
              onChange={(e) => pickVendor(e.target.value)}
            >
              <option value="">{t('common.chooseVendor')}</option>
              {vendors.rows.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('purchases.doc.receivingStore')} required>
            <select className="in" required value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              <option value="">{t('common.chooseStore')}</option>
              {stores.rows.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('common.date')} grow={false} width={160} required>
            <DateInput label={t('common.date')} required value={date} onChange={setDate} />
          </Field>
        </div>
        <div className="row">
          <Field label={t('common.currency')} grow={false} width={110}>
            <input
              className="in"
              maxLength={3}
              required
              value={currency}
              onChange={(e) => setCurrency(e.target.value.toUpperCase())}
            />
          </Field>
          {!etb && (
            <Field label={t('purchases.doc.exchangeRateToEtb')} grow={false} width={170}>
              <input
                className="in"
                inputMode="decimal"
                required
                value={rate}
                onChange={(e) => setRate(e.target.value)}
              />
            </Field>
          )}
          <Field label={t('purchases.doc.paymentDue')} grow={false} width={160}>
            <DateInput label={t('purchases.doc.paymentDue')} value={dueDate} onChange={setDueDate} />
          </Field>
          <Field label={t('purchases.doc.vendorInvoiceNo')}>
            <input className="in" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} />
          </Field>
        </div>
      </div>

      <div className="card stack">
        <h2 className="h">{t('purchases.doc.itemsReceived')}</h2>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('common.item')}</th>
                <th className="num">{t('common.quantity')}</th>
                <th className="num">{t('purchases.doc.unitPrice', { v: currency || '—' })}</th>
                <th className="num">{t('common.valueEtb')}</th>
                {tax.taxEnabled && <th>{t('common.tax')}</th>}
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
                      onChange={(itemId) => setLines(setAt(lines, i, { itemId, orderLineId: null }))}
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
                      aria-label={t('purchases.doc.unitPriceLine', { v: i + 1 })}
                      inputMode="decimal"
                      required
                      value={l.unitPrice}
                      onChange={(e) => setLines(setAt(lines, i, { unitPrice: e.target.value }))}
                    />
                  </td>
                  <td className="num">{fmtMoney(preview(l.qty, l.unitPrice, rateNow))}</td>
                  {tax.taxEnabled && (
                    <td style={{ minWidth: 140 }}>
                      <select
                        className="in"
                        aria-label={t('purchases.doc.taxLine', { v: i + 1 })}
                        value={l.taxRateId}
                        onChange={(e) => setLines(setAt(lines, i, { taxRateId: e.target.value }))}
                      >
                        <option value="">{t('purchases.doc.itemAposSTax')}</option>
                        <option value="none">{t('purchases.doc.noTax')}</option>
                        {tax.rates
                          .filter((r) => r.kind !== 'withholding')
                          .map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name} ({fmtDec(r.ratePct)}%)
                            </option>
                          ))}
                      </select>
                    </td>
                  )}
                  <td>
                    {lines.length > 1 && (
                      <button type="button" className="btn small" onClick={() => removeLine(i)}>
                        {t('common.remove')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <button type="button" className="btn small" onClick={() => setLines([...lines, blankLine()])}>
            {t('common.addLine')}
          </button>
        </div>
      </div>

      <div className="card stack">
        <h2 className="h">{t('purchases.doc.additionalCostsEtbAddedTo')}</h2>
        {costs.length === 0 && (
          <p className="muted" style={{ margin: 0 }}>
            {t('purchases.doc.none')}
          </p>
        )}
        {costs.map((c, ci) => (
          <div key={ci} className="stack" style={{ borderBottom: '1px solid #eef0f2', paddingBottom: 12 }}>
            <div className="row">
              <Field label={t('purchases.doc.cost')} grow={false} width={150}>
                <select
                  className="in"
                  value={c.kind}
                  onChange={(e) => setCosts(setAt(costs, ci, { kind: e.target.value }))}
                >
                  {ADDITIONAL_COST_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {KIND_LABEL()[k]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t('purchases.doc.description')}>
                <input
                  className="in"
                  value={c.description}
                  onChange={(e) => setCosts(setAt(costs, ci, { description: e.target.value }))}
                />
              </Field>
              <Field label={t('common.amountEtb')} grow={false} width={150}>
                <input
                  className="in"
                  inputMode="decimal"
                  required
                  value={c.amount}
                  onChange={(e) => setCosts(setAt(costs, ci, { amount: e.target.value }))}
                />
              </Field>
              <Field label={t('purchases.doc.shareAcrossLines')} grow={false} width={160}>
                <select
                  className="in"
                  value={c.method}
                  onChange={(e) => setCosts(setAt(costs, ci, { method: e.target.value }))}
                >
                  {Object.entries(METHOD_LABEL()).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </Field>
              <label className="check">
                <input
                  type="checkbox"
                  checked={c.payableToVendor}
                  onChange={(e) => setCosts(setAt(costs, ci, { payableToVendor: e.target.checked }))}
                />
                {t('purchases.doc.owedToThisVendor')}
              </label>
              <button type="button" className="btn small" onClick={() => setCosts(removeAt(costs, ci))}>
                {t('common.remove')}
              </button>
            </div>
            {c.method === 'manual' && (
              <div className="stack">
                <span className="lbl">
                  {t('purchases.doc.amountPerLineMustAdd', {
                    amount: fmtMoney(c.amount),
                    v: fmtMoney(sum(c.manualAmounts)),
                  })}
                </span>
                <div className="row">
                  {lines.map((l, li) => {
                    const it = items.find((x) => x.id === l.itemId) ?? l.current;
                    return (
                      <Field
                        key={li}
                        label={it ? it.name : t('purchases.doc.line', { v: li + 1 })}
                        grow={false}
                        width={160}
                      >
                        <input
                          className="in"
                          inputMode="decimal"
                          aria-label={t('purchases.doc.manualAmountLine', { v: li + 1 })}
                          value={c.manualAmounts[li] ?? ''}
                          onChange={(e) => {
                            const m = lines.map((_, k) => c.manualAmounts[k] ?? '');
                            m[li] = e.target.value;
                            setCosts(setAt(costs, ci, { manualAmounts: m }));
                          }}
                        />
                      </Field>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ))}
        <div>
          <button
            type="button"
            className="btn small"
            onClick={() =>
              setCosts([
                ...costs,
                {
                  kind: 'freight',
                  description: '',
                  amount: '',
                  method: 'by_value',
                  payableToVendor: false,
                  manualAmounts: [],
                },
              ])
            }
          >
            {t('purchases.doc.addCost')}
          </button>
        </div>
      </div>

      <div className="card stack">
        <h2 className="h">{t('purchases.doc.money')}</h2>
        <table className="tbl" style={{ maxWidth: 420 }}>
          <tbody>
            <tr>
              <td>{t('purchases.doc.goodsValue')}</td>
              <td className="num">{t('purchases.doc.etb', { goods: fmtMoney(goods) })}</td>
            </tr>
            <tr>
              <td>{t('purchases.doc.additionalCosts')}</td>
              <td className="num">{t('purchases.doc.etb2', { extra: fmtMoney(extra) })}</td>
            </tr>
            <tr>
              <td>
                <b>{t('purchases.doc.totalLandedCost')}</b>
              </td>
              <td className="num">
                <b>{t('common.etb', { v: fmtMoney(sum([goods, extra])) })}</b>
              </td>
            </tr>
          </tbody>
        </table>
        <p className="muted" style={{ margin: 0 }}>
          {t('purchases.doc.aPreviewTheFinalAmounts')}
        </p>
        {canPay && (
          <div className="row">
            <Field label={t('purchases.doc.paidNowEtbOptional')} grow={false} width={190}>
              <input
                className="in"
                inputMode="decimal"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
              />
            </Field>
            <Field label={t('purchases.doc.paidBy')} grow={false} width={170}>
              <select className="in" value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {PAY_LABEL()[m]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('purchases.doc.reference')}>
              <input className="in" value={payRef} onChange={(e) => setPayRef(e.target.value)} />
            </Field>
          </div>
        )}
        <Field label={t('common.note')}>
          <textarea className="in" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>

      <div className="row">
        <button type="button" className="btn primary" disabled={act.busy} onClick={() => void post()}>
          {t('purchases.doc.postPurchase')}
        </button>
        <button className="btn" disabled={act.busy}>
          {t('common.saveDraft')}
        </button>
        {purchase && (
          <button type="button" className="btn" disabled={act.busy} onClick={() => void discard()}>
            {t('common.discardDraft')}
          </button>
        )}
      </div>
    </form>
  );
}

function PurchaseView({
  p,
  onChanged,
  onReload,
}: {
  p: Purchase;
  onChanged(p: Purchase): void;
  onReload(): void;
}) {
  const { can } = useSession();
  const cost = p.lines.some((l) => l.landedUnitCost !== undefined);
  const posted = p.status === 'posted';
  return (
    <div className="stack">
      <DocHead
        back="/purchases"
        backLabel={t('common.purchases')}
        title={t('purchases.doc.purchase', { number: docNo(p.number) })}
        status={p.status}
      >
        {posted && p.paymentStatus !== 'paid' && can('payments.record') && (
          <a className="btn" href={`/payments/new?direction=out&partyId=${p.vendor.id}`}>
            {t('common.recordPayment')}
          </a>
        )}
        {posted && can('returns.create') && (
          <a className="btn" href={`/purchase-returns/new?purchaseId=${p.id}`}>
            {t('purchases.doc.returnGoods')}
          </a>
        )}
        {posted && can('purchases.cancel') && (
          <CancelPosted
            url={`/api/purchases/${p.id}/cancel`}
            label={t('purchases.doc.cancelPurchase')}
            explain={t('purchases.doc.theGoodsComeOutOf')}
            onDone={(b) => onChanged((b as { purchase: Purchase }).purchase)}
          />
        )}
      </DocHead>
      <CancelledNote c={p.cancellation} />
      <div className="card">
        <p style={{ margin: 0 }}>
          {t('purchases.doc.into', { name: p.vendor.name, name2: p.store.name })}{' '}
          <DateText value={p.purchaseDate} />
          {p.vendorInvoiceNo && t('purchases.doc.vendorInvoice', { vendorInvoiceNo: p.vendorInvoiceNo })}
          {p.currency !== 'ETB' &&
            t('purchases.doc.at', { currency: p.currency, exchangeRate: fmtDec(p.exchangeRate) })}
          {p.order && (
            <>
              {' '}
              {t('purchases.doc.fromOrder')}{' '}
              <a className="link" href={`/purchase-orders/${p.order.id}`}>
                {docNo(p.order.number)}
              </a>
            </>
          )}
        </p>
        {p.note && <p className="muted">{p.note}</p>}
      </div>
      <div className="card tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>{t('common.item')}</th>
              <th className="num">{t('common.quantity')}</th>
              <th className="num">{t('purchases.doc.unitPrice2', { currency: p.currency })}</th>
              <th className="num">{t('common.valueEtb')}</th>
              {p.taxLines.length > 0 && <th>{t('common.tax')}</th>}
              {cost && <th className="num">{t('purchases.doc.addedCostsEtb')}</th>}
              {cost && <th className="num">{t('purchases.doc.landedCostEachEtb')}</th>}
              <th>{t('common.batch')}</th>
            </tr>
          </thead>
          <tbody>
            {p.lines.map((l) => (
              <tr key={l.id}>
                <td>
                  {l.item.sku} — {l.item.name}
                </td>
                <td className="num">{l.qty}</td>
                <td className="num">{fmtDec(l.unitPrice, 2)}</td>
                <td className="num">{fmtMoney(l.lineTotalBase)}</td>
                {p.taxLines.length > 0 && (
                  <td>{l.taxRate ? `${l.taxRate.name} · ${fmtMoney(l.taxAmount)}` : '—'}</td>
                )}
                {cost && <td className="num">{fmtMoney(l.allocatedAdditionalCost)}</td>}
                {cost && <td className="num">{l.landedUnitCost ?? '—'}</td>}
                <td>{l.batch?.batchNo ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {p.costs.length > 0 && (
        <div className="card tbl-wrap">
          <h2 className="h">{t('purchases.doc.additionalCosts')}</h2>
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('purchases.doc.cost')}</th>
                <th>{t('purchases.doc.shared')}</th>
                <th>{t('purchases.doc.owedToVendor')}</th>
                <th className="num">{t('common.amountEtb')}</th>
              </tr>
            </thead>
            <tbody>
              {p.costs.map((c) => (
                <tr key={c.id}>
                  <td>
                    {KIND_LABEL()[c.kind] ?? c.kind}
                    {c.description && <span className="muted"> · {c.description}</span>}
                  </td>
                  <td>{METHOD_LABEL()[c.method] ?? c.method}</td>
                  <td>{c.payableToVendor ? t('common.yes') : t('common.no')}</td>
                  <td className="num">{fmtMoney(c.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="card">
        <table className="tbl" style={{ maxWidth: 420 }}>
          <tbody>
            <tr>
              <td>{t('purchases.doc.goodsValue')}</td>
              <td className="num">{t('purchases.doc.etb3', { goodsTotal: fmtMoney(p.goodsTotal) })}</td>
            </tr>
            <tr>
              <td>{t('purchases.doc.additionalCosts')}</td>
              <td className="num">
                {t('purchases.doc.etb4', { additionalCostTotal: fmtMoney(p.additionalCostTotal) })}
              </td>
            </tr>
            {posted &&
              p.taxLines.map((tl) => (
                <tr key={`${tl.kind}${tl.ratePct}`}>
                  <td>
                    {t('common.on', {
                      kind: tl.kind.toUpperCase(),
                      ratePct: fmtDec(tl.ratePct),
                      base: fmtMoney(tl.base),
                    })}
                  </td>
                  <td className="num">{t('purchases.doc.etb5', { tax: fmtMoney(tl.tax) })}</td>
                </tr>
              ))}
            {posted && (
              <>
                <tr>
                  <td>{t('purchases.doc.owedToVendorTotal')}</td>
                  <td className="num">
                    {t('purchases.doc.etb6', { vendorPayableTotal: fmtMoney(p.vendorPayableTotal) })}
                  </td>
                </tr>
                <tr>
                  <td>{t('common.paid')}</td>
                  <td className="num">{t('purchases.doc.etb7', { paidTotal: fmtMoney(p.paidTotal) })}</td>
                </tr>
                {p.creditedTotal !== '0.00' && (
                  <tr>
                    <td>{t('purchases.doc.creditedByReturns')}</td>
                    <td className="num">
                      {t('purchases.doc.etb8', { creditedTotal: fmtMoney(p.creditedTotal) })}
                    </td>
                  </tr>
                )}
                <tr>
                  <td>
                    <strong>{t('purchases.doc.stillOwed')}</strong>
                  </td>
                  <td className="num">
                    <strong>{t('purchases.doc.etb9', { outstanding: fmtMoney(p.outstanding) })}</strong>
                  </td>
                </tr>
                <tr>
                  <td>{t('common.payment')}</td>
                  <td className="num">
                    <StatusPill status={p.paymentStatus} />
                  </td>
                </tr>
              </>
            )}
          </tbody>
        </table>
      </div>
      <WithholdingCard info={p.withholding} direction="out" docId={p.id} onRecorded={onReload} />
      {p.payments.length > 0 && (
        <div className="card stack">
          <h2 className="h">{t('common.payments')}</h2>
          <ul style={{ margin: 0 }}>
            {p.payments.map((x) => (
              <li key={x.id}>
                <a className="link" href={`/payments/${x.id}`}>
                  {x.number}
                </a>{' '}
                · <DateText value={x.date} />{' '}
                {t('purchases.doc.etb10', {
                  v: PAYMENT_METHOD_LABEL()[x.method] ?? x.method,
                  v2: x.method === 'withholding' && x.reference && ` ${x.reference}`,
                  amount: fmtMoney(x.amount),
                })}
                {x.status === 'void' && <span className="pill bad"> {t('purchases.doc.void')}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
