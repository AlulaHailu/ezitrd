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

const KIND_LABEL: Record<string, string> = {
  freight: 'Freight',
  customs: 'Customs duty',
  clearing: 'Clearing',
  insurance: 'Insurance',
  other: 'Other',
};
const METHOD_LABEL: Record<string, string> = {
  by_value: 'By value',
  by_qty: 'By quantity',
  manual: 'Manual split',
};
const PAY_LABEL: Record<string, string> = {
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  mobile_money: 'Mobile money',
  cheque: 'Cheque',
  other: 'Other',
};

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
  if (!isNew && !doc) return <div className="muted">Loading…</div>;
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
    void act.run(saveDraft, null, 'Draft saved.');
  }

  function post() {
    const payment =
      canPay && payAmount.trim()
        ? { amount: payAmount.trim(), method: payMethod, reference: payRef }
        : undefined;
    void act.run(saveDraft, step('post', { payment }), 'Purchase posted. Stock is in.');
  }

  async function discard() {
    if (!purchase || !(await ask(DISCARD_DRAFT))) return;
    void act.run(null, step('discard'), 'Draft discarded.');
  }

  const goods = sum(lines.map((l) => preview(l.qty, l.unitPrice, rateNow)));
  const extra = sum(costs.map((c) => c.amount));
  return (
    <form className="stack" onSubmit={submit}>
      <DocHead
        quiet={act.busy}
        back="/purchases"
        backLabel="Purchases"
        title={purchase ? `Purchase ${docNo(purchase.number)}` : 'New purchase'}
        status={purchase?.status}
      />
      {orderId && <p className="sub">Receiving goods from order {docNo(orderNo)}</p>}
      <Alerts error={act.error || vendors.error || stores.error || itemsError} notice={act.notice} />

      <div className="card stack">
        <div className="row">
          <Field label="Vendor" required>
            <select
              className="in"
              required
              value={vendorId}
              disabled={!!orderId}
              onChange={(e) => pickVendor(e.target.value)}
            >
              <option value="">Choose vendor…</option>
              {vendors.rows.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Receiving store" required>
            <select className="in" required value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              <option value="">Choose store…</option>
              {stores.rows.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Date" grow={false} width={160} required>
            <DateInput label="Date" required value={date} onChange={setDate} />
          </Field>
        </div>
        <div className="row">
          <Field label="Currency" grow={false} width={110}>
            <input
              className="in"
              maxLength={3}
              required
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
          <Field label="Payment due" grow={false} width={160}>
            <DateInput label="Payment due" value={dueDate} onChange={setDueDate} />
          </Field>
          <Field label="Vendor invoice no.">
            <input className="in" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} />
          </Field>
        </div>
      </div>

      <div className="card stack">
        <h2 className="h">Items received</h2>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Item</th>
                <th className="num">Quantity</th>
                <th className="num">Unit price ({currency || '—'})</th>
                <th className="num">Value (ETB)</th>
                {tax.taxEnabled && <th>Tax</th>}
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
                      onChange={(itemId) => setLines(setAt(lines, i, { itemId, orderLineId: null }))}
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
                  <td className="num">{fmtMoney(preview(l.qty, l.unitPrice, rateNow))}</td>
                  {tax.taxEnabled && (
                    <td style={{ minWidth: 140 }}>
                      <select
                        className="in"
                        aria-label={`Tax, line ${i + 1}`}
                        value={l.taxRateId}
                        onChange={(e) => setLines(setAt(lines, i, { taxRateId: e.target.value }))}
                      >
                        <option value="">Item&apos;s tax</option>
                        <option value="none">No tax</option>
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
                        Remove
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
            Add line
          </button>
        </div>
      </div>

      <div className="card stack">
        <h2 className="h">Additional costs (ETB), added to the cost of the goods</h2>
        {costs.length === 0 && (
          <p className="muted" style={{ margin: 0 }}>
            None.
          </p>
        )}
        {costs.map((c, ci) => (
          <div key={ci} className="stack" style={{ borderBottom: '1px solid #eef0f2', paddingBottom: 12 }}>
            <div className="row">
              <Field label="Cost" grow={false} width={150}>
                <select
                  className="in"
                  value={c.kind}
                  onChange={(e) => setCosts(setAt(costs, ci, { kind: e.target.value }))}
                >
                  {ADDITIONAL_COST_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {KIND_LABEL[k]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Description">
                <input
                  className="in"
                  value={c.description}
                  onChange={(e) => setCosts(setAt(costs, ci, { description: e.target.value }))}
                />
              </Field>
              <Field label="Amount (ETB)" grow={false} width={150}>
                <input
                  className="in"
                  inputMode="decimal"
                  required
                  value={c.amount}
                  onChange={(e) => setCosts(setAt(costs, ci, { amount: e.target.value }))}
                />
              </Field>
              <Field label="Share across lines" grow={false} width={160}>
                <select
                  className="in"
                  value={c.method}
                  onChange={(e) => setCosts(setAt(costs, ci, { method: e.target.value }))}
                >
                  {Object.entries(METHOD_LABEL).map(([k, v]) => (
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
                Owed to this vendor
              </label>
              <button type="button" className="btn small" onClick={() => setCosts(removeAt(costs, ci))}>
                Remove
              </button>
            </div>
            {c.method === 'manual' && (
              <div className="stack">
                <span className="lbl">
                  Amount per line (must add up to {fmtMoney(c.amount)}; now {fmtMoney(sum(c.manualAmounts))})
                </span>
                <div className="row">
                  {lines.map((l, li) => {
                    const it = items.find((x) => x.id === l.itemId) ?? l.current;
                    return (
                      <Field key={li} label={it ? it.name : `Line ${li + 1}`} grow={false} width={160}>
                        <input
                          className="in"
                          inputMode="decimal"
                          aria-label={`Manual amount, line ${li + 1}`}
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
            Add cost
          </button>
        </div>
      </div>

      <div className="card stack">
        <h2 className="h">Money</h2>
        <table className="tbl" style={{ maxWidth: 420 }}>
          <tbody>
            <tr>
              <td>Goods value</td>
              <td className="num">ETB {fmtMoney(goods)}</td>
            </tr>
            <tr>
              <td>Additional costs</td>
              <td className="num">ETB {fmtMoney(extra)}</td>
            </tr>
            <tr>
              <td>
                <b>Total landed cost</b>
              </td>
              <td className="num">
                <b>ETB {fmtMoney(sum([goods, extra]))}</b>
              </td>
            </tr>
          </tbody>
        </table>
        <p className="muted" style={{ margin: 0 }}>
          A preview. The final amounts and the landed cost of each item are worked out when you post.
        </p>
        {canPay && (
          <div className="row">
            <Field label="Paid now (ETB, optional)" grow={false} width={190}>
              <input
                className="in"
                inputMode="decimal"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
              />
            </Field>
            <Field label="Paid by" grow={false} width={170}>
              <select className="in" value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {PAY_LABEL[m]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Reference">
              <input className="in" value={payRef} onChange={(e) => setPayRef(e.target.value)} />
            </Field>
          </div>
        )}
        <Field label="Note">
          <textarea className="in" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>

      <div className="row">
        <button type="button" className="btn primary" disabled={act.busy} onClick={() => void post()}>
          Post purchase
        </button>
        <button className="btn" disabled={act.busy}>
          Save draft
        </button>
        {purchase && (
          <button type="button" className="btn" disabled={act.busy} onClick={() => void discard()}>
            Discard draft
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
        backLabel="Purchases"
        title={`Purchase ${docNo(p.number)}`}
        status={p.status}
      >
        {posted && p.paymentStatus !== 'paid' && can('payments.record') && (
          <a className="btn" href={`/payments/new?direction=out&partyId=${p.vendor.id}`}>
            Record payment
          </a>
        )}
        {posted && can('returns.create') && (
          <a className="btn" href={`/purchase-returns/new?purchaseId=${p.id}`}>
            Return goods
          </a>
        )}
        {posted && can('purchases.cancel') && (
          <CancelPosted
            url={`/api/purchases/${p.id}/cancel`}
            label="Cancel purchase"
            explain="The goods come out of stock again (dated today) and the purchase keeps its number. This only works while none of these goods were sold, moved or returned, and when no payment is recorded."
            onDone={(b) => onChanged((b as { purchase: Purchase }).purchase)}
          />
        )}
      </DocHead>
      <CancelledNote c={p.cancellation} />
      <div className="card">
        <p style={{ margin: 0 }}>
          {p.vendor.name} · into {p.store.name} · <DateText value={p.purchaseDate} />
          {p.vendorInvoiceNo && ` · vendor invoice ${p.vendorInvoiceNo}`}
          {p.currency !== 'ETB' && ` · ${p.currency} at ${fmtDec(p.exchangeRate)}`}
          {p.order && (
            <>
              {' · from order '}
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
              <th>Item</th>
              <th className="num">Quantity</th>
              <th className="num">Unit price ({p.currency})</th>
              <th className="num">Value (ETB)</th>
              {p.taxLines.length > 0 && <th>Tax</th>}
              {cost && <th className="num">Added costs (ETB)</th>}
              {cost && <th className="num">Landed cost each (ETB)</th>}
              <th>Batch</th>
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
          <h2 className="h">Additional costs</h2>
          <table className="tbl">
            <thead>
              <tr>
                <th>Cost</th>
                <th>Shared</th>
                <th>Owed to vendor</th>
                <th className="num">Amount (ETB)</th>
              </tr>
            </thead>
            <tbody>
              {p.costs.map((c) => (
                <tr key={c.id}>
                  <td>
                    {KIND_LABEL[c.kind] ?? c.kind}
                    {c.description && <span className="muted"> · {c.description}</span>}
                  </td>
                  <td>{METHOD_LABEL[c.method] ?? c.method}</td>
                  <td>{c.payableToVendor ? 'Yes' : 'No'}</td>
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
              <td>Goods value</td>
              <td className="num">ETB {fmtMoney(p.goodsTotal)}</td>
            </tr>
            <tr>
              <td>Additional costs</td>
              <td className="num">ETB {fmtMoney(p.additionalCostTotal)}</td>
            </tr>
            {posted &&
              p.taxLines.map((t) => (
                <tr key={`${t.kind}${t.ratePct}`}>
                  <td>
                    {t.kind.toUpperCase()} {fmtDec(t.ratePct)}% on {fmtMoney(t.base)}
                  </td>
                  <td className="num">ETB {fmtMoney(t.tax)}</td>
                </tr>
              ))}
            {posted && (
              <>
                <tr>
                  <td>Owed to vendor (total)</td>
                  <td className="num">ETB {fmtMoney(p.vendorPayableTotal)}</td>
                </tr>
                <tr>
                  <td>Paid</td>
                  <td className="num">ETB {fmtMoney(p.paidTotal)}</td>
                </tr>
                {p.creditedTotal !== '0.00' && (
                  <tr>
                    <td>Credited by returns</td>
                    <td className="num">ETB {fmtMoney(p.creditedTotal)}</td>
                  </tr>
                )}
                <tr>
                  <td>
                    <strong>Still owed</strong>
                  </td>
                  <td className="num">
                    <strong>ETB {fmtMoney(p.outstanding)}</strong>
                  </td>
                </tr>
                <tr>
                  <td>Payment</td>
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
          <h2 className="h">Payments</h2>
          <ul style={{ margin: 0 }}>
            {p.payments.map((x) => (
              <li key={x.id}>
                <a className="link" href={`/payments/${x.id}`}>
                  {x.number}
                </a>{' '}
                · <DateText value={x.date} /> · {PAYMENT_METHOD_LABEL[x.method] ?? x.method}
                {x.method === 'withholding' && x.reference && ` ${x.reference}`} · ETB {fmtMoney(x.amount)}
                {x.status === 'void' && <span className="pill bad"> void</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
