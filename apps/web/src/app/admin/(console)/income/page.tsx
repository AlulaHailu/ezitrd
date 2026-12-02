'use client';
// Income (D-153 step 5): what was collected per month, recurring income, plan split, payments, overdue, CSV.
import { useState } from 'react';
import Link from 'next/link';
import { adminApi, AdminApiError } from '@/lib/admin-api';
import { ErrorNote, fmtDay, fmtEtb, useAdminData } from '@/lib/admin-ui';

interface Pay {
  id: string;
  tenantId: string;
  business: string;
  plan: string;
  period: string | null;
  paidAt: string;
  net: string;
  vat: string;
  total: string;
  method: string;
  reference: string | null;
  recordedBy: string | null;
  voided: boolean;
  voidReason: string | null;
}
interface Report {
  month: string;
  vatRegistered: boolean;
  months: { month: string; net: string; vat: string; total: string; mrr: string }[];
  byPlan: { plan: string; period: string; payments: number; net: string }[];
  payments: Pay[];
  totals: { net: string; vat: string; total: string };
  overdue: {
    tenantId: string;
    business: string;
    status: string;
    plan: string;
    period: string;
    owes: string;
    since: string;
  }[];
  vatWatch: { threshold: string | null; collected12m: string; percent: number | null; warn: boolean };
}

function Bars({ rows, label }: { rows: { month: string; v: string }[]; label: string }) {
  const [asTable, setAsTable] = useState(false);
  // Heights are drawing only; the figures are the server's exact strings.
  const max = Math.max(1, ...rows.map((r) => Number(r.v)));
  return (
    <div className="adm-section">
      <h2>
        {label} (ETB){' '}
        <button className="btn small" style={{ marginLeft: 8 }} onClick={() => setAsTable(!asTable)}>
          {asTable ? 'Show as chart' : 'Show as table'}
        </button>
      </h2>
      {asTable ? (
        <table className="adm-table">
          <tbody>
            {rows.map((r) => (
              <tr key={r.month}>
                <td>{r.month}</td>
                <td className="num">{fmtEtb(r.v)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="adm-bars" role="img" aria-label={label}>
          {rows.map((r) => (
            <div className="col" key={r.month} title={`${r.month}: ${fmtEtb(r.v)} ETB`}>
              <div className="bar" style={{ height: `${(Number(r.v) / max) * 100}%` }} />
              {r.month.slice(5)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function IncomePage() {
  const [month, setMonth] = useState('');
  const { data, error } = useAdminData<Report>(`/api/admin/income${month ? `?month=${month}` : ''}`);
  const [csvError, setCsvError] = useState('');

  async function csv() {
    setCsvError('');
    try {
      const r = await adminApi<{ filename: string; csv: string }>(
        `/api/admin/income/csv${month ? `?month=${month}` : ''}`,
      );
      const url = URL.createObjectURL(new Blob([r.csv], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = r.filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setCsvError(e instanceof AdminApiError ? e.message : 'Could not make the file.');
    }
  }

  return (
    <>
      <h1>Income</h1>
      <ErrorNote error={error || csvError} />
      {data && (
        <>
          {!data.vatRegistered && <p className="muted">EziTrd is not VAT-registered: no VAT is charged.</p>}
          {data.vatWatch.threshold && (
            <p
              className={data.vatWatch.warn ? 'error' : 'muted'}
              role={data.vatWatch.warn ? 'alert' : undefined}
            >
              Last 12 months collected: {fmtEtb(data.vatWatch.collected12m)} ETB, {data.vatWatch.percent}% of
              the VAT registration threshold ({fmtEtb(data.vatWatch.threshold)} ETB).
            </p>
          )}
          <div className="adm-tiles">
            <div className="adm-tile">
              <div className="label">Collected in {data.month} (net)</div>
              <div className="value">{fmtEtb(data.totals.net)}</div>
            </div>
            <div className="adm-tile">
              <div className="label">VAT collected</div>
              <div className="value">{fmtEtb(data.totals.vat)}</div>
            </div>
            <div className="adm-tile">
              <div className="label">Total received</div>
              <div className="value">{fmtEtb(data.totals.total)}</div>
            </div>
          </div>
          <Bars
            label="Collected per month (net)"
            rows={data.months.map((m) => ({ month: m.month, v: m.net }))}
          />
          <Bars
            label="Recurring income per month"
            rows={data.months.map((m) => ({ month: m.month, v: m.mrr }))}
          />

          <div className="adm-section">
            <h2>By plan and period (last 12 months, net)</h2>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Plan</th>
                  <th>Period</th>
                  <th className="num">Payments</th>
                  <th className="num">Net (ETB)</th>
                </tr>
              </thead>
              <tbody>
                {data.byPlan.map((p) => (
                  <tr key={`${p.plan}-${p.period}`}>
                    <td>{p.plan}</td>
                    <td>{p.period}</td>
                    <td className="num">{p.payments}</td>
                    <td className="num">{fmtEtb(p.net)}</td>
                  </tr>
                ))}
                {!data.byPlan.length && (
                  <tr>
                    <td colSpan={4} className="muted">
                      No payments yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="adm-section">
            <h2>Payments</h2>
            <div className="adm-filters">
              <label>
                Month{' '}
                <select value={month || data.month} onChange={(e) => setMonth(e.target.value)}>
                  {[...data.months].reverse().map((m) => (
                    <option key={m.month} value={m.month}>
                      {m.month}
                    </option>
                  ))}
                </select>
              </label>
              <button className="btn small" onClick={() => void csv()}>
                Download CSV for the accountant
              </button>
            </div>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Business</th>
                  <th>Plan</th>
                  <th>Period</th>
                  <th className="num">Net</th>
                  <th className="num">VAT</th>
                  <th className="num">Total</th>
                  <th>Reference</th>
                  <th>Recorded by</th>
                </tr>
              </thead>
              <tbody>
                {data.payments.map((p) => (
                  <tr key={p.id} className={p.voided ? 'void' : ''}>
                    <td>{fmtDay(p.paidAt)}</td>
                    <td>
                      <Link href={`/admin/businesses/${p.tenantId}`}>{p.business}</Link>
                    </td>
                    <td>{p.plan}</td>
                    <td>{p.period ?? '—'}</td>
                    <td className="num">{fmtEtb(p.net)}</td>
                    <td className="num">{fmtEtb(p.vat)}</td>
                    <td className="num">{fmtEtb(p.total)}</td>
                    <td>{p.voided ? `Voided: ${p.voidReason ?? ''}` : (p.reference ?? '')}</td>
                    <td>{p.recordedBy ?? '—'}</td>
                  </tr>
                ))}
                {!data.payments.length && (
                  <tr>
                    <td colSpan={9} className="muted">
                      No payments in {data.month}.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="adm-section">
            <h2>Overdue</h2>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Business</th>
                  <th>Status</th>
                  <th>Last plan</th>
                  <th>Paid until</th>
                  <th className="num">Would owe (ETB, net)</th>
                </tr>
              </thead>
              <tbody>
                {data.overdue.map((o) => (
                  <tr key={o.tenantId}>
                    <td>
                      <Link href={`/admin/businesses/${o.tenantId}`}>{o.business}</Link>
                    </td>
                    <td>{o.status === 'grace' ? 'In grace' : 'Read-only'}</td>
                    <td>
                      {o.plan} / {o.period}
                    </td>
                    <td>{fmtDay(o.since)}</td>
                    <td className="num">{fmtEtb(o.owes)}</td>
                  </tr>
                ))}
                {!data.overdue.length && (
                  <tr>
                    <td colSpan={5} className="muted">
                      Nobody is overdue.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
