'use client';
// Users admin (users.manage): invite by email, change role, deactivate/reactivate, resend invite.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api, ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import { DateText } from '@/lib/dates';
import { t } from '@/lib/i18n';

interface Role {
  id: string;
  code: string;
  name: string;
}
interface User {
  id: string;
  email: string;
  fullName: string;
  status: 'active' | 'invited' | 'inactive';
  isActive: boolean;
  lastLoginAt: string | null;
  role: Role;
}

const STATUS_CLASS = { active: 'ok', invited: 'warn', inactive: 'mute' } as const;

export default function UsersPage() {
  const { can, session } = useSession();
  const [users, setUsers] = useState<User[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [form, setForm] = useState({ email: '', fullName: '', roleId: '' });
  const allowed = can('users.manage');

  const load = useCallback(async () => {
    const [u, r] = await Promise.all([
      api<{ users: User[] }>('/api/users'),
      api<{ roles: Role[] }>('/api/roles'),
    ]);
    setUsers(u.users);
    setRoles(r.roles);
    setForm((f) =>
      f.roleId ? f : { ...f, roleId: r.roles.find((x) => x.code === 'sales')?.id ?? r.roles[0]?.id ?? '' },
    );
  }, []);

  useEffect(() => {
    if (allowed) load().catch((e: ApiError) => setError(e.message));
  }, [allowed, load]);

  if (!allowed) return <NoAccess />;

  async function run(action: () => Promise<unknown>, success: string) {
    setError('');
    setNotice('');
    try {
      await action();
      setNotice(success);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('common.somethingWentWrong'));
    }
  }

  function invite(e: FormEvent) {
    e.preventDefault();
    void run(
      async () => {
        await api('/api/users', { method: 'POST', body: form });
        setForm((f) => ({ ...f, email: '', fullName: '' }));
      },
      t('users.list.inviteSentTo', { email: form.email }),
    );
  }

  return (
    <>
      <h1>{t('users.list.users')}</h1>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}

      <form className="card stack" onSubmit={invite}>
        <h2 className="h">{t('users.list.inviteAUser')}</h2>
        <p className="muted" style={{ margin: 0 }}>
          {t('users.list.theyGetAnEmailLink')}
        </p>
        <div className="row">
          <div className="grow">
            <label className="lbl" htmlFor="fn">
              {t('users.list.fullName')}
            </label>
            <input
              id="fn"
              className="in"
              required
              value={form.fullName}
              onChange={(e) => setForm({ ...form, fullName: e.target.value })}
            />
          </div>
          <div className="grow">
            <label className="lbl" htmlFor="em">
              {t('common.email')}
            </label>
            <input
              id="em"
              className="in"
              type="email"
              required
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </div>
          <div style={{ minWidth: 160 }}>
            <label className="lbl" htmlFor="rl">
              {t('users.list.role')}
            </label>
            <select
              id="rl"
              className="in"
              value={form.roleId}
              onChange={(e) => setForm({ ...form, roleId: e.target.value })}
            >
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
          <button className="btn primary">{t('users.list.sendInvite')}</button>
        </div>
      </form>

      <div className="card tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>{t('common.name')}</th>
              <th>{t('common.email')}</th>
              <th>{t('users.list.role')}</th>
              <th>{t('common.status')}</th>
              <th>{t('users.list.lastSignIn')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.map((u) => {
              const self = u.id === session?.user.id;
              return (
                <tr key={u.id}>
                  <td>
                    {u.fullName}
                    {self && <span className="muted"> {t('users.list.you')}</span>}
                  </td>
                  <td>{u.email}</td>
                  <td>
                    <select
                      className="in"
                      style={{ height: 32, minWidth: 130 }}
                      value={u.role.id}
                      disabled={self}
                      aria-label={t('users.list.roleFor', { fullName: u.fullName })}
                      onChange={(e) =>
                        void run(
                          () =>
                            api(`/api/users/${u.id}`, { method: 'PATCH', body: { roleId: e.target.value } }),
                          t('users.list.roleChangedFor', { fullName: u.fullName }),
                        )
                      }
                    >
                      {roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <span className={`pill ${STATUS_CLASS[u.status]}`}>{u.status}</span>
                  </td>
                  <td className="muted">
                    <DateText value={u.lastLoginAt} time />
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {u.status === 'invited' && (
                      <button
                        className="btn small"
                        onClick={() =>
                          void run(
                            () => api(`/api/users/${u.id}/resend-invite`, { method: 'POST' }),
                            t('users.list.inviteReSentTo', { email: u.email }),
                          )
                        }
                      >
                        {t('users.list.resendInvite')}
                      </button>
                    )}{' '}
                    {!self && (
                      <button
                        className="btn small"
                        onClick={() =>
                          void run(
                            () =>
                              api(`/api/users/${u.id}`, { method: 'PATCH', body: { isActive: !u.isActive } }),
                            `${u.fullName} ${u.isActive ? 'deactivated' : 'reactivated'}.`,
                          )
                        }
                      >
                        {u.isActive ? t('common.deactivate') : t('common.reactivate')}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
