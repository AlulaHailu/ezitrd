'use client';
// Statement of account for one customer or vendor (D-117): /statement?kind=customer|vendor&id=<id>.
// Opening balance = everything dated before "From"; then documents and payments by date with a running balance.
import { useEffect, useState } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from '@/lib/api';
import { today } from '@/lib/docs';
import { useSession } from '@/lib/session';
import { Alerts, errorText, Field, fmtMoney } from '@/lib/ui';
import { DateInput, DateText } from '@/lib/dates';

interface Statement {
  party: { id: string; name: string };
  from: string;
  to: string;
  opening: string;
  closing: string;
  lines: { date: string; type: string; id: string; number: string; amount: string; balance: string }[];
}

const TYPE: Record<string, { label: string; path: string }> = {
  sale: { label: 'Sale', path: '/sales' },
  sales_return: { label: 'Return', path: '/sales-returns' },
  purchase: { label: 'Purchase', path: '/purchases' },
  purchase_return: { label: 'Return to vendor', path: '/purchase-returns' },
  payment: { label: 'Payment', path: '/payments' },
};

function firstOfMonth(d: string): string {
  return `${d.slice(0, 8)}01`;
}

export default function StatementPage() {
  const { can } = useSession();
  const [kind, setKind] = useState<'customer' | 'vendor'>('customer');
  const [id, setId] = useState('');
  const [from, setFrom] = useState(firstOfMonth(today()));
  const [to, setTo] = useState(today());
  const [s, setS] = useState<Statement | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setKind(q.get('kind') === 'vendor' ? 'vendor' : 'customer');
    setId(q.get('id') ?? '');
  }, []);

  useEffect(() => {
    if (!id || !from || !to || !can('reports.view')) return;
    setError('');
    api<Statement>(
      `/api/${kind === 'customer' ? 'customers' : 'vendors'}/${id}/statement?from=${from}&to=${to}`,
    )
      .then(setS)
      .catch((e) => setError(errorText(e)));
  }, [kind, id, from, to]);

  if (!can('reports.view')) return <NoAccess />;
  return (
    <div className="stack">
      <div className="crumbs no-print">
        <a className="link" href={kind === 'customer' ? '/receivables' : '/payables'}>
          ← {kind === 'customer' ? 'Receivables' : 'Payables'}
        </a>
      </div>
      <div className="head">
        <h1>Statement{s ? `: ${s.party.name}` : ''}</h1>
        <button type="button" className="btn no-print" onClick={() => window.print()}>
          Print
        </button>
      </div>
      <Alerts error={error} notice="" />
      <div className="card stack">
        <div className="row no-print">
          <Field label="From" grow={false} width={200}>
            <DateInput label="From" value={from} onChange={setFrom} />
          </Field>
          <Field label="To" grow={false} width={200}>
            <DateInput label="To" value={to} onChange={setTo} />
          </Field>
        </div>
        {s && (
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Document</th>
                  <th className="num">Amount (ETB)</th>
                  <th className="num">Balance (ETB)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>
                    <DateText value={s.from} />
                  </td>
                  <td>Opening balance</td>
                  <td />
                  <td className="num">{fmtMoney(s.opening)}</td>
                </tr>
                {s.lines.map((l) => (
                  <tr key={`${l.type}${l.id}`}>
                    <td>
                      <DateText value={l.date} />
                    </td>
                    <td>
                      {TYPE[l.type]?.label ?? l.type}{' '}
                      <a className="link" href={`${TYPE[l.type]?.path ?? ''}/${l.id}`}>
                        {l.number}
                      </a>
                    </td>
                    <td className="num">{fmtMoney(l.amount)}</td>
                    <td className="num">{fmtMoney(l.balance)}</td>
                  </tr>
                ))}
                <tr>
                  <td>
                    <DateText value={s.to} />
                  </td>
                  <td>
                    <strong>Closing balance</strong>
                  </td>
                  <td />
                  <td className="num">
                    <strong>{fmtMoney(s.closing)}</strong>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
