'use client';
// Audit log (D-153 step 3, owner only): every console sign-in and action, newest first.
import { useState } from 'react';
import { ErrorNote, fmtWhen, useAdminData } from '@/lib/admin-ui';

interface Entry {
  id: string;
  at: string;
  staff: string | null;
  action: string;
  tenantName: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
}

export default function AuditPage() {
  const [staff, setStaff] = useState('');
  const [action, setAction] = useState('');
  const p = new URLSearchParams();
  if (staff.trim()) p.set('staff', staff.trim());
  if (action.trim()) p.set('action', action.trim());
  const { data, error } = useAdminData<{ entries: Entry[] }>(`/api/admin/audit?${p.toString()}`);
  return (
    <>
      <h1>Audit log</h1>
      <div className="adm-filters">
        <input
          aria-label="Staff email"
          placeholder="Staff email"
          value={staff}
          onChange={(e) => setStaff(e.target.value)}
        />
        <input
          aria-label="Action starts with"
          placeholder="Action, e.g. payment"
          value={action}
          onChange={(e) => setAction(e.target.value)}
        />
      </div>
      <ErrorNote error={error} />
      {data && (
        <table className="adm-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Staff</th>
              <th>Action</th>
              <th>Business</th>
              <th>Change</th>
              <th>IP</th>
            </tr>
          </thead>
          <tbody>
            {data.entries.map((e) => (
              <tr key={e.id}>
                <td>{fmtWhen(e.at)}</td>
                <td>{e.staff ?? 'system'}</td>
                <td>{e.action}</td>
                <td>{e.tenantName ?? '—'}</td>
                <td>
                  <pre className="adm-json">
                    {e.before ? `${JSON.stringify(e.before)} → ` : ''}
                    {e.after ? JSON.stringify(e.after) : ''}
                  </pre>
                </td>
                <td>{e.ip ?? '—'}</td>
              </tr>
            ))}
            {data.entries.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  No entries.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </>
  );
}
