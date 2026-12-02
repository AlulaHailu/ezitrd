'use client';
// Staff (D-153 step 5): list, invite (one-time setup link, also emailed), deactivate / reactivate. Owner only.
import { useState } from 'react';
import { adminApi, AdminApiError } from '@/lib/admin-api';
import { FormDialog } from '@/lib/admin-dialog';
import { ErrorNote, fmtWhen, useAdminData } from '@/lib/admin-ui';

interface Row {
  id: string;
  email: string;
  fullName: string;
  role: string;
  active: boolean;
  twoStepOn: boolean;
  lastSignInAt: string | null;
}

export default function StaffPage() {
  const { data, error, reload } = useAdminData<{ staff: Row[] }>('/api/admin/staff');
  const [inviting, setInviting] = useState(false);
  const [link, setLink] = useState<{ url: string; emailSent: boolean } | null>(null);
  const [err, setErr] = useState('');

  async function setActive(r: Row, active: boolean) {
    setErr('');
    try {
      await adminApi(`/api/admin/staff/${r.id}/active`, { method: 'POST', body: { active } });
      reload();
    } catch (e) {
      setErr(e instanceof AdminApiError ? e.message : 'Something went wrong.');
    }
  }

  return (
    <>
      <h1>Staff</h1>
      <ErrorNote error={error || err} />
      <p>
        <button className="btn primary" onClick={() => setInviting(true)}>
          Add a staff member
        </button>
      </p>
      {link && (
        <div className="adm-section" role="status">
          <p>
            {link.emailSent
              ? 'The setup link was emailed. It is also here, once:'
              : 'The email could not be sent. Give this link to the person yourself, once:'}
          </p>
          <p className="adm-secret">{link.url}</p>
          <p className="muted" style={{ fontSize: 12 }}>
            It works for 72 hours and only once. The person chooses their password and sets up their
            authenticator.
          </p>
        </div>
      )}
      {data && (
        <table className="adm-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>2-step</th>
              <th>Last sign-in</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.staff.map((r) => (
              <tr key={r.id}>
                <td>{r.fullName}</td>
                <td>{r.email}</td>
                <td>{r.role}</td>
                <td>{r.twoStepOn ? 'on' : 'not set up'}</td>
                <td>{fmtWhen(r.lastSignInAt)}</td>
                <td>{r.active ? 'active' : 'inactive'}</td>
                <td>
                  <button className="btn small" onClick={() => void setActive(r, !r.active)}>
                    {r.active ? 'Deactivate' : 'Reactivate'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {inviting && (
        <FormDialog
          title="Add a staff member"
          intro="They get a one-time link to choose a password and set up their authenticator."
          submitLabel="Send invitation"
          fields={[
            { name: 'fullName', label: 'Name', required: true },
            { name: 'email', label: 'Email', required: true },
            {
              name: 'role',
              label: 'Role',
              type: 'select',
              options: [
                { value: 'support', label: 'Support (no money, no audit log)' },
                { value: 'owner', label: 'Owner (everything)' },
              ],
            },
          ]}
          action={{ path: '/api/admin/staff' }}
          onClose={() => setInviting(false)}
          onDone={(r) => {
            setInviting(false);
            setLink({ url: String(r.setupLink), emailSent: r.emailSent !== false });
            reload();
          }}
        />
      )}
    </>
  );
}
