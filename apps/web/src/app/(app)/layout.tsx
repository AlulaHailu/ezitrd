'use client';
// Signed-in shell: left nav (only what this user may use), header with tenant and user, "Powered by EziTrd".
// Hiding nav items is cosmetic; the API refuses anything the user may not do.
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from '@/components/Icon';
import { IdleGuard } from '@/components/IdleGuard';
import { api, setIdleHandler, supportViewEnded } from '@/lib/api';
import { useBranding, useLogo } from '@/lib/branding';
import { LanguageSwitch, t } from '@/lib/i18n';
import { safeNext, signOutIdle } from '@/lib/idle';
import { useSession } from '@/lib/session';
import { NOTIFICATIONS_CHANGED } from '@/lib/notifications';
import { fmtDateTime } from '@/lib/dates';
import { SUPPORT_ACCESS_CHANGED } from '@/lib/support';

// The menu in sections by area of work (D-143), each entry with an icon and each section foldable (D-154). An
// entry shows when the user has ANY of its permissions (and, for `tax` entries, only while tax is on, D-42); a
// section with no visible entry is left out.
type NavEntry = { href: string; icon: IconName; label: string; anyOf: string[]; tax?: boolean };
const NAV = (): { id: string; section: string; entries: NavEntry[] }[] => [
  {
    id: 'overview',
    section: t('layout.overview'),
    entries: [
      { href: '/dashboard', icon: 'dashboard', label: t('layout.dashboard'), anyOf: ['dashboard.view'] },
      { href: '/reports', icon: 'reports', label: t('common.reports'), anyOf: ['reports.view'] },
    ],
  },
  {
    id: 'sales',
    section: t('common.sales'),
    entries: [
      { href: '/sales', icon: 'sales', label: t('common.sales'), anyOf: ['sales.view'] },
      { href: '/sales-returns', icon: 'returnIn', label: t('common.customerReturns'), anyOf: ['sales.view'] },
      { href: '/customers', icon: 'customers', label: t('common.customers'), anyOf: ['customers.view'] },
    ],
  },
  {
    id: 'purchasing',
    section: t('layout.purchasing'),
    entries: [
      { href: '/purchase-orders', icon: 'orders', label: t('common.purchaseOrders'), anyOf: ['orders.view'] },
      { href: '/purchases', icon: 'purchases', label: t('common.purchases'), anyOf: ['purchases.view'] },
      {
        href: '/purchase-returns',
        icon: 'returnOut',
        label: t('common.returnsToVendors'),
        anyOf: ['purchases.view'],
      },
      { href: '/vendors', icon: 'vendors', label: t('common.vendors'), anyOf: ['vendors.view'] },
    ],
  },
  {
    id: 'inventory',
    section: t('layout.inventory'),
    entries: [
      { href: '/stock', icon: 'stock', label: t('common.stock'), anyOf: ['stock.view'] },
      { href: '/items', icon: 'items', label: t('common.items2'), anyOf: ['items.view'] },
      { href: '/transfers', icon: 'transfers', label: t('common.transfers'), anyOf: ['transfers.view'] },
      { href: '/adjustments', icon: 'adjustments', label: t('layout.adjustments'), anyOf: ['stock.view'] },
    ],
  },
  {
    id: 'finance',
    section: t('layout.finance'),
    entries: [
      { href: '/payments', icon: 'payments', label: t('common.payments'), anyOf: ['payments.view'] },
      { href: '/receivables', icon: 'receivables', label: t('common.receivables'), anyOf: ['reports.view'] },
      { href: '/payables', icon: 'payables', label: t('common.payables'), anyOf: ['reports.view'] },
      {
        href: '/tax-summary',
        icon: 'tax',
        label: t('layout.taxSummary'),
        anyOf: ['reports.view'],
        tax: true,
      },
    ],
  },
  {
    id: 'admin',
    section: t('layout.administration'),
    entries: [
      {
        href: '/stores',
        icon: 'stores',
        label: t('common.storesAndUnits'),
        anyOf: ['stores.view', 'items.view'],
      },
      {
        href: '/import',
        icon: 'import',
        label: t('layout.import'),
        anyOf: ['items.manage', 'vendors.manage', 'customers.manage'],
      },
      { href: '/users', icon: 'users', label: t('layout.users'), anyOf: ['users.manage'] },
      {
        href: '/settings',
        icon: 'settings',
        label: t('layout.settings'),
        anyOf: ['settings.manage', 'reminders.manage'],
      },
    ],
  },
];

// Folded sections are remembered per browser (only which sections, nothing about the business).
const FOLDED_KEY = 'ezitrd.nav.folded';
function readFolded(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

// D-155: below this width the menu is a panel that slides in from the left (same value as the CSS rule).
const PHONE_WIDTH = '(max-width: 900px)'; // menu behind ☰: phones and upright tablets (globals.css)

/** Two letters for the user's round badge: first letters of the first two names. */
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.charAt(0) ?? '') + (parts[1]?.charAt(0) ?? '')).toUpperCase();
}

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
  const [folded, setFolded] = useState<string[]>([]);
  useEffect(() => setFolded(readFolded()), []);
  const toggle = (id: string) =>
    setFolded((f) => {
      const next = f.includes(id) ? f.filter((x) => x !== id) : [...f, id];
      try {
        localStorage.setItem(FOLDED_KEY, JSON.stringify(next));
      } catch {
        /* private mode: folding just isn't remembered */
      }
      return next;
    });

  // D-155 phone menu. Open only on a phone (the ☰ button exists only there); closes on a page change, Escape, a tap
  // outside, its close button, or when the screen becomes wide (turning a tablet). While open, the page behind is
  // inert, so keyboard focus stays inside the menu; on closing, focus goes back to ☰.
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const sideRef = useRef<HTMLElement>(null);
  // Focus goes back to ☰ only after the page is no longer inert (an inert element cannot take focus).
  const refocusButton = useRef(false);
  const closeMenu = () => {
    refocusButton.current = true;
    setMenuOpen(false);
  };
  useEffect(() => setMenuOpen(false), [path]);
  useEffect(() => {
    if (!menuOpen) {
      if (refocusButton.current) menuButton.current?.focus();
      refocusButton.current = false;
      return;
    }
    sideRef.current?.querySelector<HTMLElement>('[aria-current="page"], a, button')?.focus();
    const phone = window.matchMedia(PHONE_WIDTH);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        refocusButton.current = true;
        setMenuOpen(false);
      }
    };
    const onWidth = () => {
      if (!phone.matches) setMenuOpen(false);
    };
    document.addEventListener('keydown', onKey);
    phone.addEventListener('change', onWidth);
    return () => {
      document.removeEventListener('keydown', onKey);
      phone.removeEventListener('change', onWidth);
    };
  }, [menuOpen]);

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
  const isActive = (href: string) => path === href || path.startsWith(`${href}/`);
  const menu = NAV()
    .map((sec) => ({
      ...sec,
      entries: sec.entries.filter((n) => n.anyOf.some((p) => can(p)) && (!n.tax || taxOn)),
    }))
    .filter((sec) => sec.entries.length > 0);
  // Where am I: "Section / Page" in the header, from the menu entry of this page.
  const here = menu.flatMap((sec) => sec.entries.map((n) => ({ sec, n }))).find(({ n }) => isActive(n.href));
  // Shown in the header on a computer, inside the slide-in menu on a phone (D-155).
  const signOutButton = session.support ? (
    <button className="btn small" onClick={() => void signOut().then(() => window.close())}>
      {t('layout.closeSupportView')}
    </button>
  ) : (
    <button className="btn small" onClick={() => void signOut().then(() => router.replace('/login'))}>
      <Icon name="signOut" size={15} />
      {t('layout.signOut')}
    </button>
  );
  const languageSwitch = !session.support && <LanguageSwitch languages={session.languages} />;
  return (
    <div className={menuOpen ? 'app menu-open' : 'app'}>
      {menuOpen && <div className="side-backdrop no-print" onClick={closeMenu} aria-hidden="true" />}
      <aside className="side no-print" id="side-menu" ref={sideRef}>
        <div className="brandrow">
          <div className="logo">{logo ? <img src={logo} alt="" /> : name.charAt(0)}</div>
          <span className="brandname">{name}</span>
          <button type="button" className="menu-close" onClick={closeMenu} aria-label={t('layout.closeMenu')}>
            <Icon name="close" />
          </button>
        </div>
        <nav className="nav" aria-label={t('layout.main')}>
          {menu.map(({ id, section, entries }) => {
            // The section of the open page never folds away.
            const open = !folded.includes(id) || entries.some((n) => isActive(n.href));
            const titleId = `nav-${id}`;
            return (
              <div key={id} className="nav-section" role="group" aria-labelledby={titleId}>
                <button
                  type="button"
                  className="nav-title"
                  id={titleId}
                  aria-expanded={open}
                  onClick={() => toggle(id)}
                >
                  <span>{section}</span>
                  <Icon name="chevron" size={14} />
                </button>
                {open &&
                  entries.map((n) => {
                    const active = isActive(n.href);
                    return (
                      <a
                        key={n.href}
                        href={n.href}
                        className={active ? 'active' : ''}
                        aria-current={active ? 'page' : undefined}
                      >
                        <Icon name={n.icon} />
                        <span>{n.label}</span>
                      </a>
                    );
                  })}
              </div>
            );
          })}
        </nav>
        <div className="side-foot">
          <div className="me">
            <span className="av" aria-hidden="true">
              {initials(session.user.fullName)}
            </span>
            <span className="me-txt">
              <span className="me-name">{session.user.fullName}</span>
              <span className="me-role">{session.user.role.name}</span>
            </span>
          </div>
          <div className="side-phone">
            {languageSwitch}
            {signOutButton}
          </div>
          <div className="powered">{t('layout.poweredByEzitrd')}</div>
        </div>
      </aside>
      <div className="main" inert={menuOpen}>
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
          <button
            type="button"
            className="menu-btn"
            ref={menuButton}
            onClick={() => setMenuOpen(true)}
            aria-label={t('layout.openMenu')}
            aria-expanded={menuOpen}
            aria-controls="side-menu"
          >
            <Icon name="menu" size={20} />
          </button>
          <div className="crumbs-top">
            {here && (
              <>
                <Icon name={here.n.icon} size={16} />
                <span className="muted crumb-sec">{here.sec.section}</span>
                <span className="muted crumb-sec">/</span>
                <strong>{here.n.label}</strong>
              </>
            )}
          </div>
          <div className="top-actions">
            <a className="bell" href="/notifications" aria-label={t('layout.remindersUnread', { unread })}>
              <Icon name="bell" />
              {unread > 0 && <span className="count">{unread > 99 ? '99+' : unread}</span>}
            </a>
            <span className="desk-only">
              {languageSwitch}
              {signOutButton}
            </span>
          </div>
        </header>
        <main className="content">{children}</main>
        {!session.support && <IdleGuard />}
      </div>
    </div>
  );
}
