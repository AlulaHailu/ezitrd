'use client';
// Businesses list (D-153 step 3): saved views as tabs, filters in one row, click a row for the business page.
import Link from 'next/link';
import { useState } from 'react';
import { useAdminSession } from '@/lib/admin-session';
import { ErrorNote, fmtDay, fmtEtb, fmtWhen, StatusChip, useAdminData } from '@/lib/admin-ui';

interface Row {
  id: string;
  name: string;
  adminEmail: string | null;
  status: string;
  planName: string | null;
  trialEndsAt: string | null;
  paidUntil: string | null;
  graceEndsAt: string | null;
  users: number;
  lastActivity: string | null;
  createdAt: string;
  monthlyValue: string | null;
}

const VIEWS = [
  ['all', 'All'],
  ['trials', 'Trials'],
  ['paying', 'Paying'],
  ['overdue', 'Overdue'],
  ['read_only', 'Read-only'],
  ['closed', 'Closed'],
] as const;

export default function BusinessesPage() {
  const { session } = useAdminSession();
  const [view, setView] = useState<(typeof VIEWS)[number][0]>('all');
  const [q, setQ] = useState('');
  const [plan, setPlan] = useState('');
  const [endsSoon, setEndsSoon] = useState(false);
  const [idle14, setIdle14] = useState(false);
  const params = new URLSearchParams();
  if (view !== 'all') params.set('view', view);
  if (q.trim()) params.set('q', q.trim());
  if (plan) params.set('plan', plan);
  if (endsSoon) params.set('endsSoon', '1');
  if (idle14) params.set('idle14', '1');
  const { data, error, loading } = useAdminData<{ rows: Row[]; total: number }>(
    `/api/admin/businesses?${params.toString()}`,
  );
  const money = session?.admin.role === 'owner';
  return (
    <>
      <h1>Businesses</h1>
      <div className="adm-tabs" role="tablist">
        {VIEWS.map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={view === k}
            className={view === k ? 'on' : ''}
            onClick={() => setView(k)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="adm-filters">
        <input
          aria-label="Search"
          placeholder="Search name or email"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select aria-label="Plan" value={plan} onChange={(e) => setPlan(e.target.value)}>
          <option value="">Any plan</option>
          <option value="starter">Starter</option>
          <option value="business">Business</option>
        </select>
        <label>
          <input type="checkbox" checked={endsSoon} onChange={(e) => setEndsSoon(e.target.checked)} /> Ends
          within 7 days
        </label>
        <label>
          <input type="checkbox" checked={idle14} onChange={(e) => setIdle14(e.target.checked)} /> No activity
          for 14 days
        </label>
      </div>
      <ErrorNote error={error} />
      {loading && !data && <p className="muted">Loading…</p>}
      {data && (
        <>
          <table className="adm-table" data-testid="businesses">
            <thead>
              <tr>
                <th>Business</th>
                <th>Status</th>
                <th>Plan</th>
                <th>Ends</th>
                <th className="num">Users</th>
                <th>Last activity</th>
                <th>Created</th>
                {money && <th className="num">Monthly value</th>}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`/admin/businesses/${r.id}`}>{r.name}</Link>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {r.adminEmail}
                    </div>
                  </td>
                  <td>
                    <StatusChip status={r.status} />
                  </td>
                  <td>{r.planName ?? '—'}</td>
                  <td>
                    {r.status === 'trial'
                      ? `trial ${fmtDay(r.trialEndsAt)}`
                      : r.status === 'grace'
                        ? `grace ${fmtDay(r.graceEndsAt)}`
                        : r.paidUntil
                          ? `paid until ${fmtDay(r.paidUntil)}`
                          : '—'}
                  </td>
                  <td className="num">{r.users}</td>
                  <td>{fmtWhen(r.lastActivity)}</td>
                  <td>{fmtDay(r.createdAt)}</td>
                  {money && <td className="num">{r.monthlyValue ? fmtEtb(r.monthlyValue) : '—'}</td>}
                </tr>
              ))}
              {data.rows.length === 0 && (
                <tr>
                  <td colSpan={money ? 8 : 7} className="muted">
                    No business matches.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <p className="muted" style={{ fontSize: 12 }}>
            {data.total > data.rows.length
              ? `Showing the newest ${data.rows.length} of ${data.total}. Narrow the search.`
              : `${data.total} business(es).`}
          </p>
        </>
      )}
    </>
  );
}
