'use client';
// Signed-in console shell (D-153): dark sidebar, who is signed in, sign-out. Menu entries by role; the server
// checks every request, hiding is cosmetic. On a phone (D-155) the sidebar is a bar at the top: brand and sign-out,
// then the menu as one row that scrolls sideways.
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, type ReactNode } from 'react';
import { useAdminSession } from '@/lib/admin-session';

const MENU = [
  { href: '/admin', label: 'Overview', roles: ['owner', 'support'] },
  { href: '/admin/businesses', label: 'Businesses', roles: ['owner', 'support'] },
  { href: '/admin/signups', label: 'Signups', roles: ['owner', 'support'] },
  { href: '/admin/income', label: 'Income', roles: ['owner'] },
  { href: '/admin/plans', label: 'Plans', roles: ['owner'] },
  { href: '/admin/system', label: 'System', roles: ['owner', 'support'] },
  { href: '/admin/audit', label: 'Audit log', roles: ['owner'] },
  { href: '/admin/staff', label: 'Staff', roles: ['owner'] },
  { href: '/admin/settings', label: 'Settings', roles: ['owner'] },
];

export default function ConsoleLayout({ children }: { children: ReactNode }) {
  const { session, loading, signOut } = useAdminSession();
  const router = useRouter();
  const path = usePathname();

  useEffect(() => {
    if (!loading && !session) router.replace('/admin/login');
  }, [loading, session, router]);

  // On a phone the menu is one row that scrolls sideways (D-155): keep the current page's entry in view.
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const menu = menuRef.current;
    const active = menu?.querySelector<HTMLElement>('a.active');
    if (menu && active && menu.scrollWidth > menu.clientWidth)
      menu.scrollLeft = active.offsetLeft - (menu.clientWidth - active.offsetWidth) / 2;
  }, [path, session]);

  if (loading || !session) return <div className="adm-main">Loading…</div>;
  const { admin } = session;
  return (
    <div className="adm-shell">
      <nav className="adm-side" aria-label="Console menu">
        <div className="adm-brand">
          EziTrd<small>Admin</small>
        </div>
        <div className="adm-nav" ref={menuRef}>
          {MENU.filter((m) => m.roles.includes(admin.role)).map((m) => (
            <a
              key={m.href}
              href={m.href}
              className={
                path === m.href || (m.href !== '/admin' && path.startsWith(`${m.href}/`)) ? 'active' : ''
              }
            >
              {m.label}
            </a>
          ))}
        </div>
        <div className="adm-who">
          <span className="adm-who-name">{admin.fullName}</span>
          <span className="adm-who-mail">
            {admin.email} · {admin.role}
          </span>
          <button
            className="btn small"
            onClick={() => void signOut().then(() => router.replace('/admin/login'))}
          >
            Sign out
          </button>
        </div>
      </nav>
      <main className="adm-main">{children}</main>
    </div>
  );
}
