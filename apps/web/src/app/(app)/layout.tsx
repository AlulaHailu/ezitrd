'use client';
// Signed-in shell: left nav (only what this user may use), header with tenant and user, "Powered by EziTrd".
// Hiding nav items is cosmetic; the API refuses anything the user may not do.
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { useBranding } from '@/lib/branding';
import { useSession } from '@/lib/session';

const NAV: { href: string; label: string; permission?: string }[] = [
  { href: '/dashboard', label: 'Dashboard', permission: 'dashboard.view' },
  { href: '/users', label: 'Users', permission: 'users.manage' },
  { href: '/settings', label: 'Settings', permission: 'settings.manage' },
];

export default function AppLayout({ children }: { children: ReactNode }) {
  const { session, loading, can, signOut } = useSession();
  const { branding } = useBranding();
  const router = useRouter();
  const path = usePathname();

  useEffect(() => {
    if (!loading && !session) router.replace('/login');
  }, [loading, session, router]);

  if (loading || !session) return <div className="content muted">Loading…</div>;

  const name = branding?.companyName ?? '';
  return (
    <div className="app">
      <aside className="side">
        <div className="brandrow">
          <div className="logo">
            {branding?.logoUrl ? <img src={branding.logoUrl} alt="" /> : name.charAt(0)}
          </div>
          <span>{name}</span>
        </div>
        <nav className="nav">
          {NAV.filter((n) => !n.permission || can(n.permission)).map((n) => (
            <a key={n.href} href={n.href} className={path.startsWith(n.href) ? 'active' : ''}>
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
        <header className="topbar">
          <span className="muted">{session.user.fullName}</span>
          <div className="row" style={{ alignItems: 'center' }}>
            <span className="pill mute">{session.user.role.name}</span>
            <button className="btn small" onClick={() => void signOut().then(() => router.replace('/login'))}>
              Sign out
            </button>
          </div>
        </header>
        <main className="content">{children}</main>
      </div>
    </div>
  );
}
