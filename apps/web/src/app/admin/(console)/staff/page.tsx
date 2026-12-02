'use client';
import { useEffect, useState } from 'react';
import { adminApi, AdminApiError } from '@/lib/admin-api';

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
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    adminApi<{ staff: Row[] }>('/api/admin/staff')
      .then((r) => setRows(r.staff))
      .catch((e) => setError(e instanceof AdminApiError ? e.message : 'Could not load.'));
  }, []);
  return (
    <>
      <h1>Staff</h1>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {rows && (
        <table className="adm-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>2-step</th>
              <th>Last sign-in</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.fullName}</td>
                <td>{r.email}</td>
                <td>{r.role}</td>
                <td>{r.twoStepOn ? 'on' : 'not set up'}</td>
                <td>{r.lastSignInAt ? new Date(r.lastSignInAt).toLocaleString() : '—'}</td>
                <td>{r.active ? 'active' : 'inactive'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
