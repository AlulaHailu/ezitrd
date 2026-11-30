'use client';
// Signed-in shell: left nav (only what this user may use), header with tenant and user, "Powered by EziTrd".
// Hiding nav items is cosmetic; the API refuses anything the user may not do.
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { IdleGuard } from '@/components/IdleGuard';
import { api, setIdleHandler } from '@/lib/api';
import { useBranding } from '@/lib/branding';
import { LanguageSwitch } from '@/lib/i18n';
import { safeNext, signOutIdle } from '@/lib/idle';
import { useSession } from '@/lib/session';
import { NOTIFICATIONS_CHANGED } from '@/lib/notifications';

// The menu in sections by area of work (D-143). An entry shows when the user has ANY of its permissions (and,
// for `tax` entries, only while tax is on, D-42); a section with no visible entry is left out.
type NavEntry = { href: string; label: string; anyOf: string[]; tax?: boolean };
const NAV: { section: string; entries: NavEntry[] }[] = [
  {
    section: 'Overview',
    entries: [
      { href: '/dashboard', label: 'Dashboard', anyOf: ['dashboard.view'] },
      { href: '/reports', label: 'Reports', anyOf: ['reports.view'] },
    ],
  },
  {
    section: 'Sales',
    entries: [
      { href: '/sales', label: 'Sales', anyOf: ['sales.view'] },
      { href: '/sales-returns', label: 'Customer returns', anyOf: ['sales.view'] },
      { href: '/customers', label: 'Customers', anyOf: ['customers.view'] },
    ],
  },
  {
    section: 'Purchasing',
    entries: [
      { href: '/purchase-orders', label: 'Purchase orders', anyOf: ['orders.view'] },
      { href: '/purchases', label: 'Purchases', anyOf: ['purchases.view'] },
      { href: '/purchase-returns', label: 'Returns to vendors', anyOf: ['purchases.view'] },
      { href: '/vendors', label: 'Vendors', anyOf: ['vendors.view'] },
    ],
  },
  {
    section: 'Inventory',
    entries: [
      { href: '/stock', label: 'Stock', anyOf: ['stock.view'] },
      { href: '/items', label: 'Items', anyOf: ['items.view'] },
      { href: '/transfers', label: 'Transfers', anyOf: ['transfers.view'] },
      { href: '/adjustments', label: 'Adjustments', anyOf: ['stock.view'] },
    ],
  },
  {
    section: 'Finance',
    entries: [
      { href: '/payments', label: 'Payments', anyOf: ['payments.view'] },
      { href: '/receivables', label: 'Receivables', anyOf: ['reports.view'] },
      { href: '/payables', label: 'Payables', anyOf: ['reports.view'] },
      { href: '/tax-summary', label: 'Tax summary', anyOf: ['reports.view'], tax: true },
    ],
  },
  {
    section: 'Administration',
    entries: [
      { href: '/stores', label: 'Stores and units', anyOf: ['stores.view', 'items.view'] },
      { href: '/import', label: 'Import', anyOf: ['items.manage', 'vendors.manage', 'customers.manage'] },
      { href: '/users', label: 'Users', anyOf: ['users.manage'] },
      { href: '/settings', label: 'Settings', anyOf: ['settings.manage', 'reminders.manage'] },
    ],
  },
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

  // Unread reminders for the bell. Read on every page change and when the Reminders page marks something read,
  // never on a timer: a background request would count as activity and defeat the 15-minute idle sign-out (D-83).
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!signedIn) return;
    const load = () =>
      api<{ unread: number }>('/api/notifications/count')
        .then((r) => setUnread(r.unread))
        .catch(() => undefined);
    load();
    window.addEventListener(NOTIFICATIONS_CHANGED, load);
    return () => window.removeEventListener(NOTIFICATIONS_CHANGED, load);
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
        <nav className="nav" aria-label="Main">
          {NAV.map(({ section, entries }) => {
            const shown = entries.filter((n) => n.anyOf.some((p) => can(p)) && (!n.tax || taxOn));
            if (shown.length === 0) return null;
            const id = `nav-${section.toLowerCase()}`;
            return (
              <div key={section} className="nav-section" role="group" aria-labelledby={id}>
                <div className="nav-title" id={id}>
                  {section}
                </div>
                {shown.map((n) => {
                  const active = path === n.href || path.startsWith(`${n.href}/`);
                  return (
                    <a
                      key={n.href}
                      href={n.href}
                      className={active ? 'active' : ''}
                      aria-current={active ? 'page' : undefined}
                    >
                      {n.label}
                    </a>
                  );
                })}
              </div>
            );
          })}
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
            <a className="bell" href="/notifications" aria-label={`Reminders, ${unread} unread`}>
              Reminders{unread > 0 && <span className="count">{unread > 99 ? '99+' : unread}</span>}
            </a>
            <LanguageSwitch languages={session.languages} />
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
