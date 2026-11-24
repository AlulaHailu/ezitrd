'use client';
// One payment (D-115, D-116). /payments/new records one: money in from a customer or out to a vendor, allocated to
// that party's open documents (oldest due first, prefilled); whatever is not allocated stays on account.
// /payments/new?direction=in&partyId=<id> starts with the party chosen. A posted payment can allocate what is
// still on account, or be voided with a reason (its documents then owe that money again).
import { dec, money, type Dec } from '@ezitrd/shared';
import { useRouter } from 'next/navigation';
import { use, useEffect, useState, type FormEvent } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import {
  CancelPosted,
  carryMessage,
  DocHead,
  MethodSelect,
  PAYMENT_METHOD_LABEL,
  today,
  useCustomers,
  useDoc,
  useVendors,
} from '@/lib/docs';
import { useSession } from '@/lib/session';
import { Alerts, errorText, Field, fmtDec, fmtMoney, useAction } from '@/lib/ui';
import { DateInput, DateText } from '@/lib/dates';

interface Payment {
  id: string;
  number: string;
  direction: 'in' | 'out';
  status: string;
  party: { kind: 'customer' | 'vendor'; id: string; name: string };
  date: string;
  amount: string;
  method: string;
  reference: string | null;
  withholding?: { base: string; ratePct: string } | null;
  note: string | null;
  allocated: string;
  unallocated: string;
  voided: { at: string; by: string; reason: string } | null;
  allocations: {
    id: string;
    amount: string;
    doc: { type: 'sale' | 'purchase'; id: string; number: string | null; date: string | null };
  }[];
}
interface OpenDoc {
  id: string;
  number: string;
  date: string;
  dueDate: string | null;
  total: string;
  outstanding: string;
}

export default function PaymentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const isNew = id === 'new';
  const { can } = useSession();
  const { doc, setDoc, loadError } = useDoc<Payment>(
    isNew ? null : `/api/payments/${id}`,
    (b) => (b as { payment: Payment }).payment,
  );
  if (!can('payments.view')) return <NoAccess />;
  if (isNew) return can('payments.record') ? <NewPayment /> : <NoAccess />;
  if (loadError) return <Alerts error={loadError} notice="" />;
  if (!doc) return <div className="muted">Loading…</div>;
  return <PaymentView p={doc} onChanged={setDoc} />;
}

const parse = (s: string): Dec | null => {
  try {
    const d = dec(s.trim());
    return d.isNegative() ? null : d;
  } catch {
    return null;
  }
};

/** Spread `amount` over the documents, oldest due first (they arrive in that order from the API). */
function oldestFirst(amount: string, docs: OpenDoc[]): Record<string, string> {
  let left = parse(amount) ?? dec('0');
  const out: Record<string, string> = {};
  for (const d of docs) {
    const owed = dec(d.outstanding);
    const take = left.lessThan(owed) ? left : owed;
    out[d.id] = take.greaterThan(0) ? money(take) : '';
    left = left.minus(take);
  }
  return out;
}

/** Open documents of one party with an amount box each; `amounts` is keyed by document id. */
function AllocationTable({
  docs,
  amounts,
  onChange,
  kind,
}: {
  docs: OpenDoc[];
  amounts: Record<string, string>;
  onChange(id: string, v: string): void;
  kind: 'customer' | 'vendor';
}) {
  if (docs.length === 0) return <p className="muted">Nothing is owed on any posted document.</p>;
  return (
    <div className="tbl-wrap">
      <table className="tbl">
        <thead>
          <tr>
            <th>{kind === 'customer' ? 'Sale' : 'Purchase'}</th>
            <th>Date</th>
            <th>Due</th>
            <th className="num">Total (ETB)</th>
            <th className="num">Owed (ETB)</th>
            <th className="num">Pay now (ETB)</th>
          </tr>
        </thead>
        <tbody>
          {docs.map((d) => (
            <tr key={d.id}>
              <td>
                <a className="link" href={`/${kind === 'customer' ? 'sales' : 'purchases'}/${d.id}`}>
                  {d.number}
                </a>
              </td>
              <td>
                <DateText value={d.date} />
              </td>
              <td>{d.dueDate ? <DateText value={d.dueDate} /> : '—'}</td>
              <td className="num">{fmtMoney(d.total)}</td>
              <td className="num">{fmtMoney(d.outstanding)}</td>
              <td style={{ width: 150 }}>
                <input
                  className="in"
                  aria-label={`Pay now, ${d.number}`}
                  inputMode="decimal"
                  value={amounts[d.id] ?? ''}
                  onChange={(e) => onChange(d.id, e.target.value)}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const allocationsOf = (amounts: Record<string, string>) =>
  Object.entries(amounts)
    .filter(([, v]) => {
      const d = parse(v);
      return d !== null && d.greaterThan(0);
    })
    .map(([docId, v]) => ({ docId, amount: v.trim() }));

const totalOf = (amounts: Record<string, string>) =>
  money(allocationsOf(amounts).reduce((s: Dec, a) => s.plus(dec(a.amount)), dec('0')));

function NewPayment() {
  const router = useRouter();
  const act = useAction();
  const [direction, setDirection] = useState<'in' | 'out'>('in');
  const [partyId, setPartyId] = useState('');
  // ?direction=in|out&partyId=<id> (from a sale or purchase): read once in the browser.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get('direction') === 'out') setDirection('out');
    if (q.get('partyId')) setPartyId(q.get('partyId')!);
  }, []);
  const customers = useCustomers();
  const vendors = useVendors();
  const [date, setDate] = useState(today());
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('cash');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [docs, setDocs] = useState<OpenDoc[]>([]);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [manual, setManual] = useState(false);
  const kind = direction === 'in' ? 'customer' : 'vendor';

  useEffect(() => {
    setDocs([]);
    setAmounts({});
    setManual(false);
    if (!partyId) return;
    api<{ documents: OpenDoc[] }>(
      `/api/${kind === 'customer' ? 'customers' : 'vendors'}/${partyId}/open-items`,
    )
      .then((b) => setDocs(b.documents))
      .catch((e) => act.setError(errorText(e)));
  }, [partyId, kind]);

  // Until the user types an allocation, the amount is spread over the oldest documents.
  useEffect(() => {
    if (!manual) setAmounts(oldestFirst(amount, docs));
  }, [amount, docs, manual]);

  const allocated = totalOf(amounts);
  const amountDec = parse(amount);
  const onAccount = amountDec ? money(amountDec.minus(dec(allocated))) : '';

  async function submit(e: FormEvent) {
    e.preventDefault();
    await act.run(async () => {
      const r = await api<{ payment: Payment }>('/api/payments', {
        method: 'POST',
        body: {
          direction,
          partyId,
          date,
          amount: amount.trim(),
          method,
          reference,
          note,
          allocations: allocationsOf(amounts),
        },
      });
      carryMessage('notice', `Payment ${r.payment.number} recorded.`);
      router.replace(`/payments/${r.payment.id}`);
    });
  }

  const parties = direction === 'in' ? customers.rows : vendors.rows;
  return (
    <form className="stack" onSubmit={submit}>
      <DocHead quiet={act.busy} back="/payments" backLabel="Payments" title="Record payment" />
      <Alerts error={act.error || customers.error || vendors.error} notice={act.notice} />
      <div className="card stack">
        <div className="row">
          <Field label="Direction" grow={false} width={240}>
            <select
              className="in"
              value={direction}
              onChange={(e) => {
                setDirection(e.target.value as 'in' | 'out');
                setPartyId('');
              }}
            >
              <option value="in">Money in from a customer</option>
              <option value="out">Money out to a vendor</option>
            </select>
          </Field>
          <Field label={direction === 'in' ? 'Customer' : 'Vendor'}>
            <select className="in" required value={partyId} onChange={(e) => setPartyId(e.target.value)}>
              <option value="">Choose…</option>
              {parties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Date" grow={false} width={160}>
            <DateInput label="Date" required value={date} onChange={setDate} />
          </Field>
        </div>
        <div className="row">
          <Field label="Amount (ETB)" grow={false} width={180}>
            <input
              className="in"
              inputMode="decimal"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </Field>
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
        <Field label="Note">
          <textarea className="in" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      {partyId && (
        <div className="card stack">
          <h2 className="h">Pay these documents (oldest first)</h2>
          <AllocationTable
            docs={docs}
            amounts={amounts}
            kind={kind}
            onChange={(id, v) => {
              setManual(true);
              setAmounts({ ...amounts, [id]: v });
            }}
          />
          <p style={{ margin: 0 }}>
            Allocated ETB <strong>{fmtMoney(allocated)}</strong>
            {onAccount && (
              <>
                {' · '}stays on account ETB <strong>{fmtMoney(onAccount)}</strong>
              </>
            )}
          </p>
        </div>
      )}
      <div className="row">
        <button className="btn primary" disabled={act.busy || !partyId}>
          Record payment
        </button>
      </div>
    </form>
  );
}

function PaymentView({ p, onChanged }: { p: Payment; onChanged(p: Payment): void }) {
  const { can } = useSession();
  const act = useAction();
  const [docs, setDocs] = useState<OpenDoc[]>([]);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const canAllocate = p.status === 'posted' && p.unallocated !== '0.00' && can('payments.record');
  const kind = p.party.kind;

  useEffect(() => {
    if (!canAllocate) return;
    api<{ documents: OpenDoc[] }>(
      `/api/${kind === 'customer' ? 'customers' : 'vendors'}/${p.party.id}/open-items`,
    )
      .then((b) => {
        setDocs(b.documents);
        setAmounts(oldestFirst(p.unallocated, b.documents));
      })
      .catch((e) => act.setError(errorText(e)));
  }, [canAllocate, p.unallocated, p.party.id, kind]);

  async function allocate() {
    await act.run(async () => {
      const r = await api<{ payment: Payment }>(`/api/payments/${p.id}/allocate`, {
        method: 'POST',
        body: { allocations: allocationsOf(amounts) },
      });
      onChanged(r.payment);
    }, 'Allocated.');
  }

  return (
    <div className="stack">
      <DocHead
        quiet={act.busy}
        back="/payments"
        backLabel="Payments"
        title={`Payment ${p.number}`}
        status={p.status}
      >
        {p.status === 'posted' && can('payments.record') && (
          <CancelPosted
            url={`/api/payments/${p.id}/void`}
            label="Void payment"
            explain="The payment stops counting. Every document it paid owes that money again. The number is kept."
            onDone={(b) => onChanged((b as { payment: Payment }).payment)}
          />
        )}
      </DocHead>
      <Alerts error={act.error} notice={act.notice} />
      {p.voided && (
        <div className="error" role="note">
          Voided <DateText value={p.voided.at} time />
          {p.voided.by && ` by ${p.voided.by}`}: {p.voided.reason}.
        </div>
      )}
      <div className="card">
        <p style={{ margin: 0 }}>
          {p.direction === 'in' ? 'Money in from ' : 'Money out to '}
          {p.party.name} · <DateText value={p.date} /> · {PAYMENT_METHOD_LABEL[p.method] ?? p.method}
          {p.reference && (p.withholding ? ` · receipt ${p.reference}` : ` · ref ${p.reference}`)} · ETB{' '}
          <strong>{fmtMoney(p.amount)}</strong>
          {p.withholding &&
            ` · ${fmtDec(p.withholding.ratePct)}% of ETB ${fmtMoney(p.withholding.base)} before VAT`}
        </p>
        {p.note && <p className="muted">{p.note}</p>}
      </div>
      <div className="card stack">
        <h2 className="h">Allocated to</h2>
        {p.allocations.length === 0 ? (
          <p className="muted">Nothing yet.</p>
        ) : (
          <ul style={{ margin: 0 }}>
            {p.allocations.map((a) => (
              <li key={a.id}>
                <a className="link" href={`/${a.doc.type === 'sale' ? 'sales' : 'purchases'}/${a.doc.id}`}>
                  {a.doc.number}
                </a>{' '}
                · ETB {fmtMoney(a.amount)}
              </li>
            ))}
          </ul>
        )}
        {p.status === 'posted' && (
          <p style={{ margin: 0 }}>
            On account (not allocated): ETB <strong>{fmtMoney(p.unallocated)}</strong>
          </p>
        )}
      </div>
      {canAllocate && (
        <div className="card stack">
          <h2 className="h">Allocate what is on account</h2>
          <AllocationTable
            docs={docs}
            amounts={amounts}
            kind={kind}
            onChange={(id, v) => setAmounts({ ...amounts, [id]: v })}
          />
          {docs.length > 0 && (
            <div>
              <button
                type="button"
                className="btn primary"
                disabled={act.busy || allocationsOf(amounts).length === 0}
                onClick={() => void allocate()}
              >
                Allocate ETB {fmtMoney(totalOf(amounts))}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
