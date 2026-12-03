'use client';
// Signed-in shell: left nav (only what this user may use), header with tenant and user, "Powered by EziTrd".
// Hiding nav items is cosmetic; the API refuses anything the user may not do.
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { IdleGuard } from '@/components/IdleGuard';
import { api, setIdleHandler, supportViewEnded } from '@/lib/api';
import { useBranding, useLogo } from '@/lib/branding';
import { LanguageSwitch, t } from '@/lib/i18n';
import { safeNext, signOutIdle } from '@/lib/idle';
import { useSession } from '@/lib/session';
import { NOTIFICATIONS_CHANGED } from '@/lib/notifications';
import { fmtDateTime } from '@/lib/dates';
import { SUPPORT_ACCESS_CHANGED } from '@/lib/support';

// The menu in sections by area of work (D-143). An entry shows when the user has ANY of its permissions (and,
// for `tax` entries, only while tax is on, D-42); a section with no visible entry is left out.
type NavEntry = { href: string; label: string; anyOf: string[]; tax?: boolean };
const NAV = (): { section: string; entries: NavEntry[] }[] => [
  {
    section: t('layout.overview'),
    entries: [
      { href: '/dashboard', label: t('layout.dashboard'), anyOf: ['dashboard.view'] },
      { href: '/reports', label: t('common.reports'), anyOf: ['reports.view'] },
    ],
  },
  {
    section: t('common.sales'),
    entries: [
      { href: '/sales', label: t('common.sales'), anyOf: ['sales.view'] },
      { href: '/sales-returns', label: t('common.customerReturns'), anyOf: ['sales.view'] },
      { href: '/customers', label: t('common.customers'), anyOf: ['customers.view'] },
    ],
  },
  {
    section: t('layout.purchasing'),
    entries: [
      { href: '/purchase-orders', label: t('common.purchaseOrders'), anyOf: ['orders.view'] },
      { href: '/purchases', label: t('common.purchases'), anyOf: ['purchases.view'] },
      { href: '/purchase-returns', label: t('common.returnsToVendors'), anyOf: ['purchases.view'] },
      { href: '/vendors', label: t('common.vendors'), anyOf: ['vendors.view'] },
    ],
  },
  {
    section: t('layout.inventory'),
    entries: [
      { href: '/stock', label: t('common.stock'), anyOf: ['stock.view'] },
      { href: '/items', label: t('common.items2'), anyOf: ['items.view'] },
      { href: '/transfers', label: t('common.transfers'), anyOf: ['transfers.view'] },
      { href: '/adjustments', label: t('layout.adjustments'), anyOf: ['stock.view'] },
    ],
  },
  {
    section: t('layout.finance'),
    entries: [
      { href: '/payments', label: t('common.payments'), anyOf: ['payments.view'] },
      { href: '/receivables', label: t('common.receivables'), anyOf: ['reports.view'] },
      { href: '/payables', label: t('common.payables'), anyOf: ['reports.view'] },
      { href: '/tax-summary', label: t('layout.taxSummary'), anyOf: ['reports.view'], tax: true },
    ],
  },
  {
    section: t('layout.administration'),
    entries: [
      { href: '/stores', label: t('common.storesAndUnits'), anyOf: ['stores.view', 'items.view'] },
      {
        href: '/import',
        label: t('layout.import'),
        anyOf: ['items.manage', 'vendors.manage', 'customers.manage'],
      },
      { href: '/users', label: t('layout.users'), anyOf: ['users.manage'] },
      { href: '/settings', label: t('layout.settings'), anyOf: ['settings.manage', 'reminders.manage'] },
    ],
  },
];

export default function AppLayout({ children }: { children: ReactNode }) {
  const { session, loading, can, signOut } = useSession();
  const { branding } = useBranding();
  const logo = useLogo(branding?.logoUrl);
  const router = useRouter();
  const path = usePathname();

  // Registered before the first refresh runs (child effects run before the provider's), so an idle session
  // found on page load also lands on "signed out after 15 minutes of inactivity".
  useEffect(() => setIdleHandler(signOutIdle), []);

  // Tax on/off decides whether tax entries show; read once per signed-in user (path change re-reads it, so
  // turning tax on in Settings shows the entry on the next page).
  const [taxOn, setTaxOn] = useState(false);
  // D-153 step 7: while the business lets EziTrd support look, every page says so (read with the same /api/me).
  const [supportUntil, setSupportUntil] = useState<string | null>(null);
  const [supportN, setSupportN] = useState(0);
  const signedIn = !!session;
  useEffect(() => {
    if (!signedIn) return;
    api<{ taxEnabled: boolean; supportAccessUntil: string | null }>('/api/me')
      .then((m) => {
        setTaxOn(m.taxEnabled);
        setSupportUntil(m.supportAccessUntil);
      })
      .catch(() => undefined);
  }, [signedIn, path, supportN]);
  useEffect(() => {
    const again = () => setSupportN((x) => x + 1);
    window.addEventListener(SUPPORT_ACCESS_CHANGED, again);
    return () => window.removeEventListener(SUPPORT_ACCESS_CHANGED, again);
  }, []);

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
    // A support view that ended (grant ended, token refused) goes to its own page, not to the sign-in page.
    if (supportViewEnded()) return void router.replace('/support-view');
    const next = safeNext(window.location.pathname + window.location.search);
    router.replace(next ? `/login?next=${encodeURIComponent(next)}` : '/login');
  }, [loading, session, router]);

  if (loading || !session) return <div className="content muted">{t('common.loading')}</div>;

  const name = branding?.companyName ?? '';
  return (
    <div className="app">
      <aside className="side no-print">
        <div className="brandrow">
          <div className="logo">{logo ? <img src={logo} alt="" /> : name.charAt(0)}</div>
          <span>{name}</span>
        </div>
        <nav className="nav" aria-label={t('layout.main')}>
          {NAV().map(({ section, entries }) => {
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
        <div className="powered">{t('layout.poweredByEzitrd')}</div>
      </aside>
      <div className="main">
        {session.support ? (
          <div className="banner support-banner" role="status">
            {t('layout.supportViewBanner', {
              name: session.workspace.name,
              until: fmtDateTime(session.support.until, session.calendar),
            })}
          </div>
        ) : (
          supportUntil && (
            <div className="banner support-banner" role="status">
              {t('layout.supportAccessOpenUntil', { until: fmtDateTime(supportUntil, session.calendar) })}{' '}
              {can('settings.manage') && (
                <button
                  className="btn small"
                  onClick={() =>
                    void api('/api/settings/support-access/end', { method: 'POST' })
                      .then(() => window.dispatchEvent(new Event(SUPPORT_ACCESS_CHANGED)))
                      .catch(() => undefined)
                  }
                >
                  {t('layout.endSupportAccessNow')}
                </button>
              )}
            </div>
          )
        )}
        {branding?.status === 'read_only' && (
          <div className="banner">{t('layout.thisWorkspaceIsReadOnly')}</div>
        )}
        {branding?.status === 'grace' && (
          <div className="banner">{t('layout.yourSubscriptionHasEndedRenew')}</div>
        )}
        <header className="topbar no-print">
          <span className="muted">{session.user.fullName}</span>
          <div className="row" style={{ alignItems: 'center' }}>
            <a className="bell" href="/notifications" aria-label={t('layout.remindersUnread', { unread })}>
              {t('common.reminders')}
              {unread > 0 && <span className="count">{unread > 99 ? '99+' : unread}</span>}
            </a>
            {!session.support && <LanguageSwitch languages={session.languages} />}
            <span className="pill mute">{session.user.role.name}</span>
            {session.support ? (
              <button className="btn small" onClick={() => void signOut().then(() => window.close())}>
                {t('layout.closeSupportView')}
              </button>
            ) : (
              <button
                className="btn small"
                onClick={() => void signOut().then(() => router.replace('/login'))}
              >
                {t('layout.signOut')}
              </button>
            )}
          </div>
        </header>
        <main className="content">{children}</main>
        {!session.support && <IdleGuard />}
      </div>
    </div>
  );
}
