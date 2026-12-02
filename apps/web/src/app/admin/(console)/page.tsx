'use client';
import { useAdminSession } from '@/lib/admin-session';

export default function ConsoleOverview() {
  const { session } = useAdminSession();
  return (
    <>
      <h1>Overview</h1>
      <div className="card" style={{ padding: 20 }}>
        <p>
          Signed in as <strong>{session?.admin.fullName}</strong> ({session?.admin.role}).
        </p>
        <p className="muted">
          Accounts and sign-in are in place. The businesses list, signups, income and the “needs attention”
          inbox follow in the next steps (docs/plans/platform-admin.md §5).
        </p>
      </div>
    </>
  );
}
