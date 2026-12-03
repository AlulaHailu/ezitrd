'use client';
// One business (D-153 step 3, read only): summary, subscription and payments (owner), users, history.
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { useEffect } from 'react';
import { adminApi } from '@/lib/admin-api';
import { FormDialog, type Field } from '@/lib/admin-dialog';
import { useAdminSession } from '@/lib/admin-session';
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
  /** D-153 step 7: open while the business lets support look (Settings -> Support access). */
  supportAccess: { until: string; reason: string | null } | null;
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
  history: {
    id: string;
    at: string;
    staff: string | null;
    action: string;
    before: unknown;
    after: unknown;
  }[];
}

const TABS = ['Summary', 'Subscription & payments', 'Users', 'Notes', 'History'] as const;

interface Note {
  id: string;
  body: string;
  followUp: string | null;
  doneAt: string | null;
  createdAt: string;
  by: string | null;
}
interface Dlg {
  title: string;
  intro?: string;
  fields: Field[];
  submitLabel: string;
  danger?: boolean;
  path: string;
  body?: (v: Record<string, string>) => unknown;
}
const PLANS = [
  { value: 'starter', label: 'Starter' },
  { value: 'business', label: 'Business' },
]; // codes of the two seeded plans (0020)
const PERIODS = [
  { value: 'month', label: 'One month' },
  { value: 'year', label: 'One year' },
];
const SIGNUP: Record<string, string> = {
  trial: '30-day trial',
  pay_first: 'Pay first',
  by_hand: 'Made by hand',
};

export default function BusinessPage() {
  const { id } = useParams<{ id: string }>();
  const { data: d, error, reload } = useAdminData<Detail>(`/api/admin/businesses/${id}`);
  const { session } = useAdminSession();
  const owner = session?.admin.role === 'owner';
  const [dlg, setDlg] = useState<Dlg | null>(null);
  const [menu, setMenu] = useState(false);
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState<(typeof TABS)[number]>('Summary');
  async function userAction(userId: string, verb: string, done: string) {
    setNotice('');
    try {
      const r = await adminApi<{ emailSent?: boolean }>(
        `/api/admin/businesses/${id}/users/${userId}/${verb}`,
        {
          method: 'POST',
          body: {},
        },
      );
      setNotice(`${done}.${r.emailSent === false ? ' The email could not be sent.' : ''}`);
      reload();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Failed.');
    }
  }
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
          <SupportViewBox businessId={id} access={d.supportAccess} />
          {owner && (
            <div className="adm-actions">
              <button
                className="primary"
                onClick={() =>
                  setDlg({
                    title: 'Record payment',
                    intro:
                      'Confirms a payment you received. The business becomes active for the paid period.',
                    submitLabel: 'Record payment',
                    path: `/api/admin/businesses/${id}/payment`,
                    fields: [
                      { name: 'plan', label: 'Plan', type: 'select', options: PLANS },
                      { name: 'period', label: 'Period', type: 'select', options: PERIODS },
                      {
                        name: 'amount',
                        label: 'Amount (ETB, before VAT)',
                        hint: 'Leave empty to use the plan price.',
                      },
                      { name: 'reference', label: 'Bank or mobile-money reference' },
                      {
                        name: 'from',
                        label: 'Period starts',
                        type: 'date',
                        hint: 'Empty = when the current period ends, or today.',
                      },
                    ],
                    body: (v) => clean(v),
                  })
                }
              >
                Record payment
              </button>
              <button
                onClick={() =>
                  setDlg({
                    title: 'Extend trial',
                    submitLabel: 'Extend trial',
                    path: `/api/admin/businesses/${id}/extend-trial`,
                    fields: [
                      {
                        name: 'days',
                        label: 'Days to add (1 to 90)',
                        type: 'number',
                        value: '14',
                        required: true,
                      },
                    ],
                    body: (v) => ({ days: Number(v.days) }),
                  })
                }
              >
                Extend trial
              </button>
              <span className="adm-more">
                <button onClick={() => setMenu(!menu)} aria-expanded={menu}>
                  More ▾
                </button>
                {menu && (
                  <div className="adm-menu" role="menu">
                    <button
                      role="menuitem"
                      onClick={() => {
                        setMenu(false);
                        setDlg({
                          title: 'Change plan',
                          intro: 'Periods already paid are not changed. The next payment uses the new plan.',
                          submitLabel: 'Change plan',
                          path: `/api/admin/businesses/${id}/change-plan`,
                          fields: [{ name: 'plan', label: 'Plan', type: 'select', options: PLANS }],
                        });
                      }}
                    >
                      Change plan
                    </button>
                    {d.summary.status !== 'read_only' && d.summary.status !== 'closed' && (
                      <button
                        role="menuitem"
                        onClick={() => {
                          setMenu(false);
                          setDlg(dangerDialog(id, d.summary.name, 'read_only'));
                        }}
                      >
                        Set read-only
                      </button>
                    )}
                    {d.summary.status !== 'closed' && (
                      <button
                        role="menuitem"
                        onClick={() => {
                          setMenu(false);
                          setDlg(dangerDialog(id, d.summary.name, 'closed'));
                        }}
                      >
                        Close business
                      </button>
                    )}
                    {(d.summary.status === 'read_only' || d.summary.status === 'closed') && (
                      <button
                        role="menuitem"
                        onClick={() => {
                          setMenu(false);
                          setDlg({
                            title: 'Reopen business',
                            intro:
                              'It returns to active if a paid period covers today, to trial if a trial is still running, otherwise to read-only.',
                            submitLabel: 'Reopen',
                            path: `/api/admin/businesses/${id}/status`,
                            fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true }],
                            body: (v) => ({ to: 'reopen', reason: v.reason }),
                          });
                        }}
                      >
                        Reopen
                      </button>
                    )}
                  </div>
                )}
              </span>
            </div>
          )}
          {notice && (
            <p className="adm-ok" role="status">
              {notice}
            </p>
          )}
          {dlg && (
            <FormDialog
              title={dlg.title}
              intro={dlg.intro}
              fields={dlg.fields}
              submitLabel={dlg.submitLabel}
              danger={dlg.danger}
              action={{ path: dlg.path, body: dlg.body }}
              onClose={() => setDlg(null)}
              onDone={(r) => {
                setDlg(null);
                setNotice(
                  `${dlg.title}: done.${r.emailSent === false ? ' The email could not be sent.' : ''}`,
                );
                reload();
              }}
            />
          )}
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
                      <th />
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
                        <td>
                          {owner && !p.voided && (
                            <button
                              className="link"
                              onClick={() =>
                                setDlg({
                                  title: 'Void payment',
                                  intro:
                                    'Use this for a payment recorded by mistake. The row stays in the list, marked void, and its paid period is cancelled.',
                                  submitLabel: 'Void payment',
                                  danger: true,
                                  path: `/api/admin/payments/${p.id}/void`,
                                  fields: [
                                    { name: 'reason', label: 'Reason', type: 'textarea', required: true },
                                  ],
                                })
                              }
                            >
                              Void
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {d.payments.length === 0 && (
                      <tr>
                        <td colSpan={9} className="muted">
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
                  <th />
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
                    <td className="adm-row-actions">
                      {u.active && (
                        <>
                          <button
                            className="link"
                            onClick={() => userAction(u.id, 'resend-invite', 'Invite sent')}
                          >
                            Resend invite
                          </button>
                          <button
                            className="link"
                            onClick={() => userAction(u.id, 'reset-email', 'Reset email sent')}
                          >
                            Reset email
                          </button>
                        </>
                      )}
                      {u.locked && (
                        <button className="link" onClick={() => userAction(u.id, 'unlock', 'Unlocked')}>
                          Unlock
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {tab === 'Users' && (
            <p className="muted">
              Resend invite works while the person has not chosen a password; Reset email works after. The
              link goes to the user's own address: you never see or set a password.
            </p>
          )}

          {tab === 'Notes' && <Notes id={id} />}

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

const clean = (v: Record<string, string>) =>
  Object.fromEntries(Object.entries(v).filter(([, x]) => x.trim() !== ''));

function dangerDialog(id: string, name: string, to: 'read_only' | 'closed'): Dlg {
  return {
    title: to === 'closed' ? 'Close business' : 'Set read-only',
    intro:
      to === 'closed'
        ? 'The business cannot sign in. Its data is kept. You can reopen it later.'
        : 'People can still sign in, look and export, but cannot add or change anything.',
    submitLabel: to === 'closed' ? 'Close business' : 'Set read-only',
    danger: true,
    path: `/api/admin/businesses/${id}/status`,
    fields: [
      { name: 'reason', label: 'Reason', type: 'textarea', required: true },
      { name: 'confirmName', label: `Type the business name: ${name}`, required: true },
    ],
    body: (v) => ({ to, reason: v.reason, confirmName: v.confirmName }),
  };
}

function Notes({ id }: { id: string }) {
  const { data, error, reload } = useAdminData<{ notes: Note[] }>(`/api/admin/businesses/${id}/notes`);
  const [adding, setAdding] = useState(false);
  useEffect(() => setAdding(false), [id]);
  return (
    <>
      <ErrorNote error={error} />
      <p>
        <button className="primary" onClick={() => setAdding(true)}>
          Add note
        </button>
      </p>
      {adding && (
        <FormDialog
          title="Add note"
          intro="Only EziTrd staff see notes. A follow-up date puts the business on the Overview list that day."
          submitLabel="Save note"
          fields={[
            { name: 'body', label: 'Note', type: 'textarea', required: true },
            { name: 'followUp', label: 'Follow up on', type: 'date' },
          ]}
          action={{
            path: `/api/admin/businesses/${id}/notes`,
            body: (v) => ({ body: v.body, followUp: v.followUp || null }),
          }}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            reload();
          }}
        />
      )}
      <table className="adm-table">
        <thead>
          <tr>
            <th>Written</th>
            <th>By</th>
            <th>Note</th>
            <th>Follow up</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {data?.notes.map((n) => (
            <tr key={n.id} className={n.doneAt ? 'void' : ''}>
              <td>{fmtWhen(n.createdAt)}</td>
              <td>{n.by ?? '—'}</td>
              <td>{n.body}</td>
              <td>{fmtDay(n.followUp)}</td>
              <td>
                {!n.doneAt && n.followUp && (
                  <button
                    className="link"
                    onClick={async () => {
                      await adminApi(`/api/admin/notes/${n.id}/done`, { method: 'POST', body: {} });
                      reload();
                    }}
                  >
                    Mark done
                  </button>
                )}
              </td>
            </tr>
          ))}
          {data?.notes.length === 0 && (
            <tr>
              <td colSpan={5} className="muted">
                No notes yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  );
}

/** D-153 step 7: the business's consent decides. Without an open grant there is nothing to open (the server says 404
 *  too). The view opens in a new tab; the token travels in the address fragment, never to a server log. */
function SupportViewBox({
  businessId,
  access,
}: {
  businessId: string;
  access: { until: string; reason: string | null } | null;
}) {
  const [error, setError] = useState('');
  if (!access)
    return (
      <p className="muted" data-testid="support-access">
        Support access: not allowed by the business. Its Admin can allow it for 24 hours in Settings → Support
        access.
      </p>
    );
  async function open() {
    setError('');
    // Open the tab now (a tab opened after an await is often blocked), then send it to the view.
    const w = window.open('', '_blank');
    try {
      const v = await adminApi<{ token: string }>(`/api/admin/businesses/${businessId}/support-view`, {
        method: 'POST',
        body: {},
      });
      if (!w) throw new Error('The browser blocked the new tab. Allow pop-ups for this site and try again.');
      w.opener = null;
      w.location.href = `/support-view#${v.token}`;
    } catch (e) {
      w?.close();
      setError(e instanceof Error ? e.message : 'Failed.');
    }
  }
  return (
    <div className="adm-actions" data-testid="support-access">
      <button onClick={() => void open()}>Open read-only view (ends {fmtWhen(access.until)})</button>
      {access.reason && <span className="muted">Problem: {access.reason}</span>}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
