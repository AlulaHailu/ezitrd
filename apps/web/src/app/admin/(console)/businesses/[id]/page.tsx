'use client';
// One business (D-153 step 3, read only): summary, subscription and payments (owner), users, history.
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ErrorNote, fmtDay, fmtEtb, fmtWhen, StatusChip, useAdminData } from '@/lib/admin-ui';

interface Detail {
  summary: {
    name: string;
    status: string;
    planName: string | null;
    trialEndsAt: string | null;
    graceEndsAt: string | null;
    paidUntil: string | null;
    createdAt: string;
    adminName: string | null;
    adminEmail: string | null;
    phone: string | null;
    language: string;
    signupType: 'trial' | 'pay_first' | 'by_hand';
    lastSignIn: string | null;
  };
  usage: { users: number; stores: number; items: number; documentsThisMonth: number };
  subscriptions: { id: string; start: string; end: string; status: string }[];
  payments:
    | {
        id: string;
        at: string | null;
        planPeriod: string | null;
        period: string | null;
        amount: string;
        net: string;
        vat: string;
        reference: string | null;
        status: string;
        voided: boolean;
        voidReason: string | null;
        recordedBy: string | null;
      }[]
    | null;
  users: {
    id: string;
    name: string;
    email: string;
    role: string;
    active: boolean;
    locked: boolean;
    lastSignIn: string | null;
  }[];
  history: { id: string; at: string; staff: string | null; action: string; before: unknown; after: unknown }[];
}

const TABS = ['Summary', 'Subscription & payments', 'Users', 'History'] as const;
const SIGNUP: Record<string, string> = { trial: '30-day trial', pay_first: 'Pay first', by_hand: 'Made by hand' };

export default function BusinessPage() {
  const { id } = useParams<{ id: string }>();
  const { data: d, error } = useAdminData<Detail>(`/api/admin/businesses/${id}`);
  const [tab, setTab] = useState<(typeof TABS)[number]>('Summary');
  const tabs = TABS.filter((t) => t !== 'Subscription & payments' || d?.payments !== null);
  return (
    <>
      <p>
        <Link href="/admin/businesses">← Businesses</Link>
      </p>
      <ErrorNote error={error} />
      {d && (
        <>
          <h1>
            {d.summary.name} <StatusChip status={d.summary.status} />
          </h1>
          <div className="adm-tabs" role="tablist">
            {tabs.map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={tab === t}
                className={tab === t ? 'on' : ''}
                onClick={() => setTab(t)}
              >
                {t}
              </button>
            ))}
          </div>

          {tab === 'Summary' && (
            <>
              <div className="adm-section">
                <dl className="adm-kv">
                  <dt>Admin</dt>
                  <dd>
                    {d.summary.adminName ?? '—'} · {d.summary.adminEmail ?? '—'}
                  </dd>
                  <dt>Phone</dt>
                  <dd>{d.summary.phone ?? '—'}</dd>
                  <dt>Language</dt>
                  <dd>{d.summary.language === 'am' ? 'Amharic' : 'English'}</dd>
                  <dt>Plan</dt>
                  <dd>{d.summary.planName ?? '—'}</dd>
                  <dt>Trial ends</dt>
                  <dd>{fmtDay(d.summary.trialEndsAt)}</dd>
                  <dt>Paid until</dt>
                  <dd>{fmtDay(d.summary.paidUntil)}</dd>
                  {d.summary.status === 'grace' && (
                    <>
                      <dt>Grace ends</dt>
                      <dd>{fmtDay(d.summary.graceEndsAt)}</dd>
                    </>
                  )}
                  <dt>Signed up</dt>
                  <dd>
                    {fmtDay(d.summary.createdAt)} · {SIGNUP[d.summary.signupType]}
                  </dd>
                  <dt>Last sign-in</dt>
                  <dd>{fmtWhen(d.summary.lastSignIn)}</dd>
                </dl>
              </div>
              <div className="adm-section">
                <h2>Usage</h2>
                <dl className="adm-kv">
                  <dt>Users</dt>
                  <dd>{d.usage.users}</dd>
                  <dt>Stores</dt>
                  <dd>{d.usage.stores}</dd>
                  <dt>Items</dt>
                  <dd>{d.usage.items}</dd>
                  <dt>Documents posted this month</dt>
                  <dd>{d.usage.documentsThisMonth}</dd>
                </dl>
              </div>
            </>
          )}

          {tab === 'Subscription & payments' && d.payments && (
            <>
              <div className="adm-section">
                <h2>Paid periods</h2>
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th>From</th>
                      <th>Until</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.subscriptions.map((s) => (
                      <tr key={s.id}>
                        <td>{fmtDay(s.start)}</td>
                        <td>{fmtDay(s.end)}</td>
                        <td>{s.status}</td>
                      </tr>
                    ))}
                    {d.subscriptions.length === 0 && (
                      <tr>
                        <td colSpan={3} className="muted">
                          No paid period yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="adm-section">
                <h2>Payments</h2>
                <table className="adm-table" data-testid="payments">
                  <thead>
                    <tr>
                      <th>Date</th>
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
                    {d.payments.map((p) => (
                      <tr
                        key={p.id}
                        className={p.voided ? 'void' : ''}
                        title={p.voided ? `Voided: ${p.voidReason ?? ''}` : ''}
                      >
                        <td>{fmtWhen(p.at)}</td>
                        <td>{p.planPeriod ?? '—'}</td>
                        <td>{p.period ?? '—'}</td>
                        <td className="num">{fmtEtb(p.net)}</td>
                        <td className="num">{fmtEtb(p.vat)}</td>
                        <td className="num">{fmtEtb(p.amount)}</td>
                        <td>{p.reference ?? '—'}</td>
                        <td>{p.recordedBy ?? '—'}</td>
                      </tr>
                    ))}
                    {d.payments.length === 0 && (
                      <tr>
                        <td colSpan={8} className="muted">
                          No payment recorded.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {tab === 'Users' && (
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Last sign-in</th>
                </tr>
              </thead>
              <tbody>
                {d.users.map((u) => (
                  <tr key={u.id}>
                    <td>{u.name}</td>
                    <td>{u.email}</td>
                    <td>{u.role}</td>
                    <td>{!u.active ? 'inactive' : u.locked ? 'locked' : 'active'}</td>
                    <td>{fmtWhen(u.lastSignIn)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {tab === 'History' && (
            <table className="adm-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Staff</th>
                  <th>Action</th>
                  <th>Change</th>
                </tr>
              </thead>
              <tbody>
                {d.history.map((h) => (
                  <tr key={h.id}>
                    <td>{fmtWhen(h.at)}</td>
                    <td>{h.staff ?? 'system'}</td>
                    <td>{h.action}</td>
                    <td>
                      <pre className="adm-json">
                        {h.before ? `${JSON.stringify(h.before)} → ` : ''}
                        {h.after ? JSON.stringify(h.after) : ''}
                      </pre>
                    </td>
                  </tr>
                ))}
                {d.history.length === 0 && (
                  <tr>
                    <td colSpan={4} className="muted">
                      Nothing recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </>
      )}
    </>
  );
}
