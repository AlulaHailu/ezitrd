'use client';
// Signed-in shell: left nav (only what this user may use), header with tenant and user, "Powered by EziTrd".
// Hiding nav items is cosmetic; the API refuses anything the user may not do.
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { IdleGuard } from '@/components/IdleGuard';
import { api, setIdleHandler } from '@/lib/api';
import { useBranding } from '@/lib/branding';
import { safeNext, signOutIdle } from '@/lib/idle';
import { useSession } from '@/lib/session';

// An entry shows when the user has ANY of its permissions (and, for `tax` entries, only while tax is on, D-42).
const NAV: { href: string; label: string; anyOf: string[]; tax?: boolean }[] = [
  { href: '/dashboard', label: 'Dashboard', anyOf: ['dashboard.view'] },
  { href: '/items', label: 'Items', anyOf: ['items.view'] },
  { href: '/sales', label: 'Sales', anyOf: ['sales.view'] },
  { href: '/sales-returns', label: 'Customer returns', anyOf: ['sales.view'] },
  { href: '/payments', label: 'Payments', anyOf: ['payments.view'] },
  { href: '/receivables', label: 'Receivables', anyOf: ['reports.view'] },
  { href: '/payables', label: 'Payables', anyOf: ['reports.view'] },
  { href: '/tax-summary', label: 'Tax summary', anyOf: ['reports.view'], tax: true },
  { href: '/purchase-orders', label: 'Orders', anyOf: ['orders.view'] },
  { href: '/purchases', label: 'Purchases', anyOf: ['purchases.view'] },
  { href: '/stock', label: 'Stock', anyOf: ['stock.view'] },
  { href: '/transfers', label: 'Transfers', anyOf: ['transfers.view'] },
  { href: '/adjustments', label: 'Adjustments', anyOf: ['stock.view'] },
  { href: '/purchase-returns', label: 'Returns to vendors', anyOf: ['purchases.view'] },
  { href: '/vendors', label: 'Vendors', anyOf: ['vendors.view'] },
  { href: '/customers', label: 'Customers', anyOf: ['customers.view'] },
  { href: '/stores', label: 'Stores and units', anyOf: ['stores.view', 'items.view'] },
  { href: '/import', label: 'Import', anyOf: ['items.manage', 'vendors.manage', 'customers.manage'] },
  { href: '/users', label: 'Users', anyOf: ['users.manage'] },
  { href: '/settings', label: 'Settings', anyOf: ['settings.manage'] },
];

export default function AppLayout({ children }: { children: ReactNode }) {
  const { session, loading, can, signOut } = useSession();
  const { branding } = useBranding();
  const router = useRouter();
  const path = usePathname();

  // Registered before the first refresh runs (child effects run before the provider's), so an idle session
  // found on page load also lands on "signed out after 15 minutes of inactivity".
  useEffect(() => setIdleHandler(signOutIdle), []);

  // Tax on/off decides whether tax entries show; read once per signed-in user (path change re-reads it, so
  // turning tax on in Settings shows the entry on the next page).
  const [taxOn, setTaxOn] = useState(false);
  const signedIn = !!session;
  useEffect(() => {
    if (!signedIn) return;
    api<{ taxEnabled: boolean }>('/api/me')
      .then((m) => setTaxOn(m.taxEnabled))
      .catch(() => undefined);
  }, [signedIn, path]);

  useEffect(() => {
    if (loading || session) return;
    const next = safeNext(window.location.pathname + window.location.search);
    router.replace(next ? `/login?next=${encodeURIComponent(next)}` : '/login');
  }, [loading, session, router]);

  if (loading || !session) return <div className="content muted">Loading…</div>;

  const name = branding?.companyName ?? '';
  return (
    <div className="app">
      <aside className="side no-print">
        <div className="brandrow">
          <div className="logo">
            {branding?.logoUrl ? <img src={branding.logoUrl} alt="" /> : name.charAt(0)}
          </div>
          <span>{name}</span>
        </div>
        <nav className="nav">
          {NAV.filter((n) => n.anyOf.some((p) => can(p)) && (!n.tax || taxOn)).map((n) => (
            <a
              key={n.href}
              href={n.href}
              className={path === n.href || path.startsWith(`${n.href}/`) ? 'active' : ''}
            >
              {n.label}
            </a>
          ))}
        </nav>
        <div className="powered">Powered by EziTrd</div>
      </aside>
      <div className="main">
        {branding?.status === 'read_only' && (
          <div className="banner">This workspace is read-only. You can look, but changes are blocked.</div>
        )}
        {branding?.status === 'grace' && (
          <div className="banner">Your subscription has ended. Renew soon to keep making changes.</div>
        )}
        <header className="topbar no-print">
          <span className="muted">{session.user.fullName}</span>
          <div className="row" style={{ alignItems: 'center' }}>
            <span className="pill mute">{session.user.role.name}</span>
            <button className="btn small" onClick={() => void signOut().then(() => router.replace('/login'))}>
              Sign out
            </button>
          </div>
        </header>
        <main className="content">{children}</main>
        <IdleGuard />
      </div>
    </div>
  );
}
