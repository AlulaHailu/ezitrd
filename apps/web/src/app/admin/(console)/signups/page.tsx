'use client';
// Signups (D-153 step 3): paid signups waiting for payment, signups not yet confirmed, blocked attempts (totals).
import { useState } from 'react';
import { FormDialog } from '@/lib/admin-dialog';
import { useAdminSession } from '@/lib/admin-session';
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
  const { data, error, reload } = useAdminData<Data>('/api/admin/signups');
  const owner = useAdminSession().session?.admin.role === 'owner';
  const [dlg, setDlg] = useState<{ kind: 'activate' | 'discard' | 'resend'; row: Row } | null>(null);
  const [notice, setNotice] = useState('');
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
            {data && t !== 'Blocked'
              ? ` (${(t === 'Waiting for payment' ? data.waiting : data.unconfirmed).length})`
              : ''}
          </button>
        ))}
      </div>
      <ErrorNote error={error} />
      {notice && (
        <p className="adm-ok" role="status">
          {notice}
        </p>
      )}
      {dlg && (
        <FormDialog
          title={
            dlg.kind === 'activate'
              ? `Record payment and open ${dlg.row.companyName}`
              : dlg.kind === 'resend'
                ? 'Resend confirmation email'
                : 'Discard signup'
          }
          intro={
            dlg.kind === 'activate'
              ? 'The business is created and active, a payment is recorded and the first Admin gets an invite email.'
              : dlg.kind === 'resend'
                ? `A new link goes to ${dlg.row.email}; the old one stops working.`
                : `${dlg.row.companyName} (${dlg.row.email}) is removed. Nothing else is deleted.`
          }
          submitLabel={
            dlg.kind === 'activate' ? 'Record payment' : dlg.kind === 'resend' ? 'Send' : 'Discard'
          }
          danger={dlg.kind === 'discard'}
          fields={
            dlg.kind === 'activate'
              ? [
                  {
                    name: 'plan',
                    label: 'Plan',
                    type: 'select',
                    value: dlg.row.planCode ?? 'starter',
                    options: [
                      { value: 'starter', label: 'Starter' },
                      { value: 'business', label: 'Business' },
                    ],
                  },
                  {
                    name: 'period',
                    label: 'Period',
                    type: 'select',
                    value: dlg.row.billingPeriod ?? 'month',
                    options: [
                      { value: 'month', label: 'One month' },
                      { value: 'year', label: 'One year' },
                    ],
                  },
                  { name: 'amount', label: 'Amount (ETB, before VAT)', hint: 'Empty = the plan price.' },
                  { name: 'reference', label: 'Bank or mobile-money reference' },
                ]
              : dlg.kind === 'discard'
                ? [{ name: 'reason', label: 'Reason', type: 'textarea', required: true }]
                : []
          }
          action={{
            path: `/api/admin/signups/${dlg.row.id}/${dlg.kind}`,
            body: (v) => Object.fromEntries(Object.entries(v).filter(([, x]) => x.trim() !== '')),
          }}
          onClose={() => setDlg(null)}
          onDone={(r) => {
            setNotice(`Done.${r.emailSent === false ? ' The email could not be sent.' : ''}`);
            setDlg(null);
            reload();
          }}
        />
      )}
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
              {owner && <th />}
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
                {owner && (
                  <td className="adm-row-actions">
                    {tab === 'Waiting for payment' && (
                      <button className="link" onClick={() => setDlg({ kind: 'activate', row: r })}>
                        Record payment
                      </button>
                    )}
                    {tab === 'Not confirmed' && (
                      <button className="link" onClick={() => setDlg({ kind: 'resend', row: r })}>
                        Resend email
                      </button>
                    )}
                    <button className="link" onClick={() => setDlg({ kind: 'discard', row: r })}>
                      Discard
                    </button>
                  </td>
                )}
              </tr>
            ))}
            {rows?.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">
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
