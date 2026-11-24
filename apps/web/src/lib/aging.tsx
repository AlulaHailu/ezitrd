'use client';
// Receivables / payables aging (D-117), shared by /receivables and /payables. Buckets by days past due; money not
// tied to a document (unallocated payments, unapplied return credit) is "unapplied" (negative), so each row's
// total equals the party balance. The party name opens its statement of account.
import { useEffect, useState } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api } from './api';
import { DateInput } from './dates';
import { useSession } from './session';
import { Alerts, errorText, Field, fmtMoney } from './ui';

interface Row {
  partyId: string;
  name: string;
  current: string;
  d1_30: string;
  d31_60: string;
  d61_90: string;
  d90_plus: string;
  unapplied: string;
  total: string;
  overdue: string;
}
type Totals = Omit<Row, 'partyId' | 'name'>;

const COLS: { key: keyof Totals; label: string }[] = [
  { key: 'current', label: 'Not yet due' },
  { key: 'd1_30', label: '1–30 days' },
  { key: 'd31_60', label: '31–60 days' },
  { key: 'd61_90', label: '61–90 days' },
  { key: 'd90_plus', label: 'Over 90 days' },
  { key: 'unapplied', label: 'Unapplied' },
  { key: 'total', label: 'Total' },
];

export function AgingPage({ kind }: { kind: 'customer' | 'vendor' }) {
  const { can } = useSession();
  const [asOf, setAsOf] = useState('');
  const [data, setData] = useState<{ asOf: string; rows: Row[]; totals: Totals } | null>(null);
  const [error, setError] = useState('');
  const url = kind === 'customer' ? '/api/receivables' : '/api/payables';

  useEffect(() => {
    if (!can('reports.view')) return;
    api<{ asOf: string; rows: Row[]; totals: Totals }>(asOf ? `${url}?asOf=${asOf}` : url)
      .then((d) => {
        setData(d);
        if (!asOf) setAsOf(d.asOf);
      })
      .catch((e) => setError(errorText(e)));
  }, [url, asOf]);

  if (!can('reports.view')) return <NoAccess />;
  const title = kind === 'customer' ? 'Receivables (customers owe us)' : 'Payables (we owe vendors)';
  return (
    <div className="stack">
      <div className="head">
        <h1>{title}</h1>
      </div>
      <Alerts error={error} notice="" />
      <div className="card stack">
        <div className="row">
          <Field label="As of" grow={false} width={200}>
            <DateInput label="As of" value={asOf} onChange={setAsOf} />
          </Field>
        </div>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{kind === 'customer' ? 'Customer' : 'Vendor'}</th>
                {COLS.map((c) => (
                  <th key={c.key} className="num">
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data?.rows.map((r) => (
                <tr key={r.partyId}>
                  <td>
                    <a className="link" href={`/statement?kind=${kind}&id=${r.partyId}`}>
                      {r.name}
                    </a>
                    {r.overdue !== '0.00' && <span className="pill bad"> overdue</span>}
                  </td>
                  {COLS.map((c) => (
                    <td key={c.key} className="num">
                      {r[c.key] === '0.00' ? '—' : fmtMoney(r[c.key])}
                    </td>
                  ))}
                </tr>
              ))}
              {data && data.rows.length === 0 && (
                <tr>
                  <td colSpan={COLS.length + 1} className="muted">
                    Nothing owed.
                  </td>
                </tr>
              )}
            </tbody>
            {data && data.rows.length > 0 && (
              <tfoot>
                <tr>
                  <td>
                    <strong>Total (ETB)</strong>
                  </td>
                  {COLS.map((c) => (
                    <td key={c.key} className="num">
                      <strong>{fmtMoney(data.totals[c.key])}</strong>
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}
