'use client';
// One sale. Draft: customer, store, cash or credit, lines. Prices come from the customer (group price, else the
// item's default price with the group discount, D-118); only users with sales.override_price may change them.
// "Post sale" saves the draft, then posts it: stock goes out FIFO, the number is given, a cash sale is paid.
// If a credit sale takes the customer over the credit limit, a warning asks to confirm (block mode: only users
// with sales.override_credit_limit can). Posted sales are never cancelled: use "Return goods" (D-113).
import { dec, money } from '@ezitrd/shared';
import { useRouter } from 'next/navigation';
import { use, useEffect, useState, type FormEvent } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api, ApiError } from '@/lib/api';
import {
  carryMessage,
  DocHead,
  docNo,
  ItemSelect,
  MethodSelect,
  PAYMENT_METHOD_LABEL,
  removeAt,
  setAt,
  StatusPill,
  sum,
  today,
  useCustomers,
  useDoc,
  useItems,
  useStores,
  useTaxRates,
  type ItemRef,
  type Named,
} from '@/lib/docs';
import { useSession } from '@/lib/session';
import { Alerts, errorText, Field, fmtDec, fmtMoney } from '@/lib/ui';
import { DateInput, DateText } from '@/lib/dates';
import { WithholdingCard, type WithholdingInfo } from '@/lib/withholding';
import { DISCARD_DRAFT, useConfirm } from '@/lib/confirm';

interface SaleLine {
  id: string;
  item: ItemRef;
  qty: string;
  unitPrice: string;
  discountPct: string;
  taxRate: { id: string; name: string; ratePct: string } | null;
  lineTotal: string;
  taxAmount: string;
  cogs?: string;
}
export interface Sale {
  id: string;
  number: string | null;
  status: string;
  paymentType: 'cash' | 'credit';
  customer: Named;
  store: Named;
  saleDate: string;
  dueDate: string | null;
  note: string | null;
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  grandTotal: string;
  paidTotal: string;
  creditedTotal: string;
  outstanding: string;
  paymentStatus: string;
  cogsTotal?: string;
  margin?: string | null;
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
  returns: { id: string; number: string; date: string; creditTotal: string; appliedTotal: string }[];
  lines: SaleLine[];
}
interface Price {
  itemId: string;
  price: string;
  discountPct: string;
  source: 'group' | 'default';
  taxRateId: string | null;
}
interface Line {
  itemId: string;
  qty: string;
  unitPrice: string;
  discountPct: string;
  taxRateId: string;
  current?: ItemRef;
}
interface CreditDetails {
  mode: 'warn' | 'block';
  limit: string;
  balance: string;
  unpaid: string;
  canOverride: boolean;
}

export default function SalePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const isNew = id === 'new';
  const { can } = useSession();
  const create = can('sales.create');
  const { doc, setDoc, reload, loadError } = useDoc<Sale>(
    isNew ? null : `/api/sales/${id}`,
    (b) => (b as { sale: Sale }).sale,
  );
  if (!can('sales.view')) return <NoAccess />;
  if (loadError) return <Alerts error={loadError} notice="" />;
  if (!isNew && !doc) return <div className="muted">Loading…</div>;
  if (isNew && !create) return <NoAccess />;
  const showForm = create && (doc ? doc.status === 'draft' : isNew);
  return showForm ? (
    <SaleForm sale={doc} onDone={setDoc} />
  ) : (
    <SaleView s={doc!} onChanged={() => void reload()} />
  );
}

const blank = (): Line => ({ itemId: '', qty: '', unitPrice: '', discountPct: '', taxRateId: '' });

function SaleForm({ sale, onDone }: { sale: Sale | null; onDone(s: Sale): void }) {
  const ask = useConfirm();
  const router = useRouter();
  const { can } = useSession();
  const override = can('sales.override_price');
  const customers = useCustomers();
  const stores = useStores();
  const tax = useTaxRates();
  const { items, error: itemsError } = useItems();
  // The saved draft (stays on this screen while the credit warning is open, even for a new sale).
  const [saved, setSaved] = useState<Sale | null>(sale);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [credit, setCredit] = useState<CreditDetails | null>(null);
  const [customerId, setCustomerId] = useState(sale?.customer.id ?? '');
  const [storeId, setStoreId] = useState(sale?.store.id ?? '');
  const [date, setDate] = useState(sale?.saleDate ?? today());
  const [paymentType, setPaymentType] = useState<'cash' | 'credit'>(sale?.paymentType ?? 'cash');
  const [dueDate, setDueDate] = useState(sale?.paymentType === 'credit' ? (sale.dueDate ?? '') : '');
  const [note, setNote] = useState(sale?.note ?? '');
  const [method, setMethod] = useState('cash');
  const [reference, setReference] = useState('');
  const [paidNow, setPaidNow] = useState('');
  const [prices, setPrices] = useState<Map<string, Price>>(new Map());
  const [lines, setLines] = useState<Line[]>(
    sale?.lines.map((l) => ({
      itemId: l.item.id,
      qty: l.qty,
      unitPrice: l.unitPrice,
      discountPct: l.discountPct,
      taxRateId: l.taxRate?.id ?? '',
      current: l.item,
    })) ?? [blank()],
  );

  // The customer's prices for the items on the lines (D-118).
  const itemKey = [...new Set(lines.map((l) => l.itemId).filter(Boolean))].sort().join(',');
  useEffect(() => {
    if (!customerId || !itemKey) return;
    api<{ prices: Price[] }>(`/api/customers/${customerId}/prices?itemIds=${itemKey}`)
      .then((b) => setPrices(new Map(b.prices.map((p) => [p.itemId, p]))))
      .catch((e) => setError(errorText(e)));
  }, [customerId, itemKey]);

  // Stock left in the chosen store for the items on the lines (owner's reference "Input 1", D-146). Shown as a
  // hint only: posting still checks stock on the server and refuses a sale that would go negative.
  const seeStock = can('stock.view');
  const [avail, setAvail] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    if (!seeStock || !storeId || !itemKey) return setAvail(new Map());
    api<{ rows: { item: { id: string }; qty: string }[] }>(
      `/api/stock/on-hand?storeId=${storeId}&includeZero=true&itemIds=${itemKey}`,
    )
      .then((b) => setAvail(new Map(b.rows.map((r) => [r.item.id, r.qty]))))
      .catch(() => setAvail(new Map()));
  }, [seeStock, storeId, itemKey]);
  /** Quantity asked for an item over all lines, or null while a quantity is not a number yet. */
  function asked(itemId: string) {
    let t = dec('0');
    for (const l of lines.filter((x) => x.itemId === itemId)) {
      if (!/^\d+(\.\d+)?$/.test(l.qty.trim())) return null;
      t = t.plus(l.qty.trim());
    }
    return t;
  }

  // Lines without their own price take the customer's price (always, for users who may not change it).
  const shown = lines.map((l) => {
    const p = prices.get(l.itemId);
    if (!p) return l;
    return {
      ...l,
      unitPrice: !override || l.unitPrice === '' ? p.price : l.unitPrice,
      discountPct: !override || l.discountPct === '' ? p.discountPct : l.discountPct,
    };
  });
  const lineTotal = (l: Line) => netPreview(l.qty, l.unitPrice, l.discountPct);

  function pickItem(i: number, itemId: string) {
    const p = prices.get(itemId);
    setLines(setAt(lines, i, { itemId, unitPrice: '', discountPct: '', taxRateId: p?.taxRateId ?? '' }));
  }
  // A new customer means new prices: clear typed prices so the customer's prices show.
  function pickCustomer(id: string) {
    setCustomerId(id);
    setLines(lines.map((l) => ({ ...l, unitPrice: '', discountPct: '' })));
  }
  // Fill the item's default tax rate once its price (with taxRateId) arrives, for lines without a choice yet.
  useEffect(() => {
    if (!tax.taxEnabled) return;
    setLines((ls) =>
      ls.map((l) =>
        l.itemId && l.taxRateId === '' && prices.get(l.itemId)?.taxRateId
          ? { ...l, taxRateId: prices.get(l.itemId)!.taxRateId! }
          : l,
      ),
    );
  }, [prices, tax.taxEnabled]);

  const body = () => ({
    customerId,
    storeId,
    saleDate: date,
    paymentType,
    dueDate: paymentType === 'credit' && dueDate ? dueDate : null,
    note,
    lines: lines.map((l) => ({
      itemId: l.itemId,
      qty: l.qty.trim(),
      ...(override && l.unitPrice.trim() ? { unitPrice: l.unitPrice.trim() } : {}),
      ...(override && l.discountPct.trim() ? { discountPct: l.discountPct.trim() } : {}),
      ...(tax.taxEnabled ? { taxRateId: l.taxRateId || null } : {}),
    })),
  });

  async function saveDraft(): Promise<Sale> {
    const s = saved
      ? (await api<{ sale: Sale }>(`/api/sales/${saved.id}`, { method: 'PATCH', body: body() })).sale
      : (await api<{ sale: Sale }>('/api/sales', { method: 'POST', body: body() })).sale;
    setSaved(s);
    return s;
  }

  /** Leave the form: a new sale moves to its own address; an existing one switches to what the server returned. */
  function finish(s: Sale, kind: 'notice' | 'error', msg: string) {
    carryMessage(kind, msg);
    if (!sale) router.replace(`/sales/${s.id}`);
    else onDone(s);
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const s = await saveDraft();
      if (!sale) finish(s, 'notice', 'Draft saved.');
      else setNotice('Draft saved.');
    });
  };

  const payment = () => {
    if (paymentType === 'cash') return { method, reference: reference.trim() || null };
    if (paidNow.trim()) return { amount: paidNow.trim(), method, reference: reference.trim() || null };
    return undefined;
  };

  async function post(confirmOverLimit: boolean) {
    await run(async () => {
      const s = confirmOverLimit && saved ? saved : await saveDraft();
      try {
        const r = await api<{ sale: Sale }>(`/api/sales/${s.id}/post`, {
          method: 'POST',
          body: { payment: payment(), confirmOverLimit },
        });
        setCredit(null);
        finish(r.sale, 'notice', `Sale ${r.sale.number} posted.`);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'CREDIT_LIMIT') return setCredit(e.details as CreditDetails);
        throw e;
      }
    });
  }

  async function discard() {
    if (!saved || !(await ask(DISCARD_DRAFT))) return;
    void run(async () => {
      const r = await api<{ sale: Sale }>(`/api/sales/${saved.id}/discard`, { method: 'POST' });
      finish(r.sale, 'notice', 'Draft discarded.');
    });
  }

  const total = sum(shown.map(lineTotal));
  return (
    <form className="stack" onSubmit={save}>
      <DocHead
        quiet={busy}
        back="/sales"
        backLabel="Sales"
        title={saved ? `Sale ${docNo(saved.number)}` : 'New sale'}
        status={saved?.status}
      />
      <Alerts error={error || customers.error || stores.error || itemsError} notice={notice} />
      {credit && (
        <div className="card stack" role="dialog" aria-label="Credit limit">
          <strong>This sale takes the customer over the credit limit.</strong>
          <p style={{ margin: 0 }}>
            Credit limit ETB {fmtMoney(credit.limit)} · owed now ETB {fmtMoney(credit.balance)} · this sale
            adds ETB {fmtMoney(credit.unpaid)}.
          </p>
          {credit.canOverride ? (
            <div className="row">
              <button type="button" className="btn primary" disabled={busy} onClick={() => void post(true)}>
                {credit.mode === 'block' ? 'Override and post' : 'Post anyway'}
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => setCredit(null)}>
                Do not post
              </button>
            </div>
          ) : (
            <p className="muted" style={{ margin: 0 }}>
              Credit sales over the limit are blocked. The draft is saved; ask a manager to post it, or take a
              payment now.
            </p>
          )}
        </div>
      )}
      <div className="card stack">
        <div className="row">
          <Field label="Customer" required>
            <select className="in" required value={customerId} onChange={(e) => pickCustomer(e.target.value)}>
              <option value="">Choose customer…</option>
              {customers.rows.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="From store" required>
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
          <Field label="Payment" grow={false} width={160} required>
            <select
              className="in"
              aria-label="Payment type"
              value={paymentType}
              onChange={(e) => setPaymentType(e.target.value as 'cash' | 'credit')}
            >
              <option value="cash">Cash</option>
              <option value="credit">Credit</option>
            </select>
          </Field>
          {paymentType === 'credit' && (
            <Field label="Due date (blank = customer terms)" grow={false} width={240}>
              <DateInput label="Due date" value={dueDate} onChange={setDueDate} />
            </Field>
          )}
        </div>
      </div>
      <div className="card stack">
        <h2 className="h">Items</h2>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Item</th>
                <th className="num">Quantity</th>
                <th className="num">Price (ETB)</th>
                <th className="num">Discount %</th>
                {tax.taxEnabled && <th>Tax</th>}
                <th className="num">Total (ETB)</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((l, i) => (
                <tr key={i}>
                  <td style={{ minWidth: 220 }}>
                    <ItemSelect
                      items={items}
                      value={l.itemId}
                      current={l.current}
                      label={`Item, line ${i + 1}`}
                      onChange={(v) => pickItem(i, v)}
                    />
                  </td>
                  <td style={{ width: 110 }}>
                    <input
                      className="in"
                      aria-label={`Quantity, line ${i + 1}`}
                      inputMode="decimal"
                      required
                      value={l.qty}
                      onChange={(e) => setLines(setAt(lines, i, { qty: e.target.value }))}
                    />
                    {l.itemId && avail.has(l.itemId) && (
                      <div
                        className={`line-hint${asked(l.itemId)?.greaterThan(avail.get(l.itemId)!) ? ' short' : ''}`}
                      >
                        Available: {fmtDec(avail.get(l.itemId)!)}
                      </div>
                    )}
                  </td>
                  <td style={{ width: 130 }}>
                    <input
                      className="in"
                      aria-label={`Price, line ${i + 1}`}
                      inputMode="decimal"
                      readOnly={!override}
                      value={l.unitPrice}
                      onChange={(e) => setLines(setAt(lines, i, { unitPrice: e.target.value }))}
                    />
                  </td>
                  <td style={{ width: 100 }}>
                    <input
                      className="in"
                      aria-label={`Discount, line ${i + 1}`}
                      inputMode="decimal"
                      readOnly={!override}
                      value={l.discountPct}
                      onChange={(e) => setLines(setAt(lines, i, { discountPct: e.target.value }))}
                    />
                  </td>
                  {tax.taxEnabled && (
                    <td style={{ minWidth: 140 }}>
                      <select
                        className="in"
                        aria-label={`Tax, line ${i + 1}`}
                        value={l.taxRateId}
                        onChange={(e) => setLines(setAt(lines, i, { taxRateId: e.target.value }))}
                      >
                        <option value="">No tax</option>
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
                  <td className="num">{fmtMoney(lineTotal(l))}</td>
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
            </tbody>
          </table>
        </div>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <button type="button" className="btn small" onClick={() => setLines([...lines, blank()])}>
            Add line
          </button>
          <span>
            Total before tax: <strong>ETB {fmtMoney(total)}</strong>
            {tax.taxEnabled && <span className="muted"> (tax is added when posting)</span>}
          </span>
        </div>
        {!override && (
          <p className="muted" style={{ margin: 0 }}>
            Prices and discounts come from the customer and item; you cannot change them.
          </p>
        )}
        <Field label="Note">
          <textarea className="in" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      <div className="card stack">
        <h2 className="h">
          {paymentType === 'cash' ? 'Payment (paid in full when posted)' : 'Paid now (optional)'}
        </h2>
        <div className="row">
          {paymentType === 'credit' && (
            <Field label="Amount paid now (ETB)" grow={false} width={200}>
              <input
                className="in"
                inputMode="decimal"
                disabled={!can('payments.record')}
                value={paidNow}
                onChange={(e) => setPaidNow(e.target.value)}
              />
            </Field>
          )}
          <Field label="Method" grow={false} width={180}>
            <MethodSelect value={method} onChange={setMethod} />
          </Field>
          <Field label="Reference (optional)" grow={false} width={220}>
            <input
              className="in"
              value={reference}
              maxLength={100}
              onChange={(e) => setReference(e.target.value)}
            />
          </Field>
        </div>
      </div>
      <div className="row">
        <button type="button" className="btn primary" disabled={busy} onClick={() => void post(false)}>
          Post sale
        </button>
        <button className="btn" disabled={busy}>
          Save draft
        </button>
        {saved && can('sales.cancel') && (
          <button type="button" className="btn" disabled={busy} onClick={() => discard()}>
            Discard draft
          </button>
        )}
      </div>
    </form>
  );
}

/** qty x price less discount %, rounded to money (decimal maths, never floats); '' while an input is not a number. */
function netPreview(qty: string, price: string, discount: string): string {
  try {
    const d = dec(discount.trim() === '' ? '0' : discount.trim());
    return money(dec(qty.trim()).times(dec(price.trim())).times(dec('100').minus(d)).dividedBy(100));
  } catch {
    return '';
  }
}

function SaleView({ s, onChanged }: { s: Sale; onChanged(): void }) {
  const { can } = useSession();
  const posted = s.status === 'posted';
  const owed = s.outstanding !== '0.00';
  return (
    <div className="stack">
      <DocHead back="/sales" backLabel="Sales" title={`Sale ${docNo(s.number)}`} status={s.status}>
        {posted && (
          <a className="btn" href={`/sales/${s.id}/print`}>
            Print invoice
          </a>
        )}
        {posted && can('returns.create') && (
          <a className="btn" href={`/sales-returns/new?saleId=${s.id}`}>
            Return goods
          </a>
        )}
        {posted && owed && can('payments.record') && (
          <a className="btn primary" href={`/payments/new?direction=in&partyId=${s.customer.id}`}>
            Record payment
          </a>
        )}
      </DocHead>
      <div className="card">
        <p style={{ margin: 0 }}>
          {s.customer.name} · from {s.store.name} · <DateText value={s.saleDate} /> ·{' '}
          {s.paymentType === 'cash' ? 'Cash sale' : 'Credit sale'}
          {s.dueDate && (
            <>
              {' · due '}
              <DateText value={s.dueDate} />
            </>
          )}
          {posted && (
            <>
              {' · '}
              <StatusPill status={s.paymentStatus} />
            </>
          )}
        </p>
        {s.note && <p className="muted">{s.note}</p>}
      </div>
      <div className="card tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">Quantity</th>
              <th className="num">Price (ETB)</th>
              <th className="num">Discount %</th>
              {s.taxLines.length > 0 && <th>Tax</th>}
              <th className="num">Total (ETB)</th>
              {s.cogsTotal !== undefined && <th className="num">Cost (ETB)</th>}
            </tr>
          </thead>
          <tbody>
            {s.lines.map((l) => (
              <tr key={l.id}>
                <td>
                  {l.item.sku} — {l.item.name}
                </td>
                <td className="num">{l.qty}</td>
                <td className="num">{fmtMoney(l.unitPrice)}</td>
                <td className="num">{l.discountPct}</td>
                {s.taxLines.length > 0 && (
                  <td>{l.taxRate ? `${l.taxRate.name} · ${fmtMoney(l.taxAmount)}` : '—'}</td>
                )}
                <td className="num">{fmtMoney(l.lineTotal)}</td>
                {s.cogsTotal !== undefined && <td className="num">{fmtMoney(l.cogs)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="card">
        <table className="tbl" style={{ maxWidth: 420, marginLeft: 'auto' }}>
          <tbody>
            <Total label="Subtotal" v={s.subtotal} />
            {s.discountTotal !== '0.00' && <Total label="Discount" v={`-${s.discountTotal}`} />}
            {s.taxLines.map((t) => (
              <Total
                key={`${t.kind}${t.ratePct}`}
                label={`${t.kind.toUpperCase()} ${fmtDec(t.ratePct)}% on ${fmtMoney(t.base)}`}
                v={t.tax}
              />
            ))}
            <Total label="Total" v={s.grandTotal} strong />
            {posted && <Total label="Paid" v={s.paidTotal} />}
            {posted && s.creditedTotal !== '0.00' && (
              <Total label="Credited by returns" v={s.creditedTotal} />
            )}
            {posted && <Total label="Still owed" v={s.outstanding} strong />}
            {s.cogsTotal !== undefined && posted && <Total label="Cost of goods" v={s.cogsTotal} />}
            {s.margin && <Total label="Margin" v={s.margin} />}
          </tbody>
        </table>
      </div>
      <WithholdingCard info={s.withholding} direction="in" docId={s.id} onRecorded={onChanged} />
      {(s.payments.length > 0 || s.returns.length > 0) && (
        <div className="card stack">
          <h2 className="h">Payments and returns</h2>
          <ul style={{ margin: 0 }}>
            {s.payments.map((p) => (
              <li key={p.id}>
                <a className="link" href={`/payments/${p.id}`}>
                  {p.number}
                </a>{' '}
                · <DateText value={p.date} /> · {PAYMENT_METHOD_LABEL[p.method] ?? p.method}
                {p.method === 'withholding' && p.reference && ` ${p.reference}`} · ETB {fmtMoney(p.amount)}
                {p.status === 'void' && <span className="pill bad"> void</span>}
              </li>
            ))}
            {s.returns.map((r) => (
              <li key={r.id}>
                Return{' '}
                <a className="link" href={`/sales-returns/${r.id}`}>
                  {r.number}
                </a>{' '}
                · <DateText value={r.date} /> · credit ETB {fmtMoney(r.creditTotal)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Total({ label, v, strong = false }: { label: string; v: string; strong?: boolean }) {
  return (
    <tr>
      <td>{strong ? <strong>{label}</strong> : label}</td>
      <td className="num">{strong ? <strong>{fmtMoney(v)}</strong> : fmtMoney(v)}</td>
    </tr>
  );
}
