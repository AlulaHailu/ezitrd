'use client';
// Signups (D-153 step 3): paid signups waiting for payment, signups not yet confirmed, blocked attempts (totals).
import { useState } from 'react';
import { ErrorNote, fmtWhen, useAdminData } from '@/lib/admin-ui';

interface Row {
  id: string;
  companyName: string;
  email: string;
  phone: string | null;
  planCode: string | null;
  billingPeriod: string | null;
  createdAt: string;
  expiresAt: string;
}
interface Data {
  waiting: Row[];
  unconfirmed: Row[];
  blocked: { outcome: string; count: number }[];
}
const TABS = ['Waiting for payment', 'Not confirmed', 'Blocked'] as const;

export default function SignupsPage() {
  const { data, error } = useAdminData<Data>('/api/admin/signups');
  const [tab, setTab] = useState<(typeof TABS)[number]>('Waiting for payment');
  const rows = tab === 'Waiting for payment' ? data?.waiting : data?.unconfirmed;
  return (
    <>
      <h1>Signups</h1>
      <div className="adm-tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            className={tab === t ? 'on' : ''}
            onClick={() => setTab(t)}
          >
            {t}
            {data && t !== 'Blocked' ? ` (${(t === 'Waiting for payment' ? data.waiting : data.unconfirmed).length})` : ''}
          </button>
        ))}
      </div>
      <ErrorNote error={error} />
      {data && tab !== 'Blocked' && (
        <table className="adm-table">
          <thead>
            <tr>
              <th>Business</th>
              <th>Email</th>
              <th>Phone</th>
              <th>Plan</th>
              <th>Started</th>
              <th>Held until</th>
            </tr>
          </thead>
          <tbody>
            {rows?.map((r) => (
              <tr key={r.id}>
                <td>{r.companyName}</td>
                <td>{r.email}</td>
                <td>{r.phone ?? '—'}</td>
                <td>{r.planCode ? `${r.planCode} / ${r.billingPeriod ?? ''}` : '30-day trial'}</td>
                <td>{fmtWhen(r.createdAt)}</td>
                <td>{fmtWhen(r.expiresAt)}</td>
              </tr>
            ))}
            {rows?.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  None.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      {data && tab === 'Blocked' && (
        <div className="adm-section">
          <h2>Last 7 days (totals only)</h2>
          {data.blocked.length === 0 ? (
            <p className="muted">Nothing recorded.</p>
          ) : (
            <dl className="adm-kv">
              {data.blocked.map((b) => (
                <div key={b.outcome} style={{ display: 'contents' }}>
                  <dt>{b.outcome}</dt>
                  <dd>{b.count}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
    </>
  );
}
