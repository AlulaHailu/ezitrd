'use client';
// Users admin (users.manage): invite by email, change role, deactivate/reactivate, resend invite.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api, ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import { DateText } from '@/lib/dates';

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
      setError(e instanceof ApiError ? e.message : 'Something went wrong.');
    }
  }

  function invite(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      await api('/api/users', { method: 'POST', body: form });
      setForm((f) => ({ ...f, email: '', fullName: '' }));
    }, `Invite sent to ${form.email}.`);
  }

  return (
    <>
      <h1>Users</h1>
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
        <h2 className="h">Invite a user</h2>
        <p className="muted" style={{ margin: 0 }}>
          They get an email link to choose their own password.
        </p>
        <div className="row">
          <div className="grow">
            <label className="lbl" htmlFor="fn">
              Full name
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
              Email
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
              Role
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
          <button className="btn primary">Send invite</button>
        </div>
      </form>

      <div className="card tbl-wrap">
        <table className="tbl">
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
            {users.map((u) => {
              const self = u.id === session?.user.id;
              return (
                <tr key={u.id}>
                  <td>
                    {u.fullName}
                    {self && <span className="muted"> (you)</span>}
                  </td>
                  <td>{u.email}</td>
                  <td>
                    <select
                      className="in"
                      style={{ height: 32, minWidth: 130 }}
                      value={u.role.id}
                      disabled={self}
                      aria-label={`Role for ${u.fullName}`}
                      onChange={(e) =>
                        void run(
                          () =>
                            api(`/api/users/${u.id}`, { method: 'PATCH', body: { roleId: e.target.value } }),
                          `Role changed for ${u.fullName}.`,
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
                            `Invite re-sent to ${u.email}.`,
                          )
                        }
                      >
                        Resend invite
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
                        {u.isActive ? 'Deactivate' : 'Reactivate'}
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
