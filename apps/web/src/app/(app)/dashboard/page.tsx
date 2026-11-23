'use client';
import { useSession } from '@/lib/session';

export default function DashboardPage() {
  const { session } = useSession();
  return (
    <>
      <h1>Dashboard</h1>
      <div className="card stack">
        <p style={{ margin: 0 }}>Welcome, {session?.user.fullName}.</p>
        <p className="muted" style={{ margin: 0 }}>
          Cash to collect, payables, sales and stock alerts will appear here once purchases and sales are
          recorded (later phases).
        </p>
      </div>
    </>
  );
}
