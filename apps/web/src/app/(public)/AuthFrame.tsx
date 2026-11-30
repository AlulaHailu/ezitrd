'use client';
// The split sign-in layout from docs/mockups-source/Main.dc.html: tenant brand panel left, form right.
import { useEffect, useState, type ReactNode } from 'react';
import { useBranding } from '@/lib/branding';
import { LanguageSwitch } from '@/lib/i18n';

export function AuthFrame({ children }: { children: ReactNode }) {
  const { branding, notFound } = useBranding();
  const [host, setHost] = useState('');
  const [home, setHome] = useState('');
  useEffect(() => {
    setHost(window.location.host);
    setHome(landingUrl(window.location));
  }, []);

  if (notFound) {
    return (
      <div className="split-form" style={{ minHeight: '100vh' }}>
        <div className="stack" style={{ maxWidth: 380 }}>
          <h1>Workspace not found</h1>
          <p className="muted">
            There is no EziTrd workspace at this address. Check the spelling of your company address.
          </p>
          {/* /workspace is the log-in page on ezitrd.com (D-147); on any other address it sends you there. */}
          <p>
            <a href="/workspace">Find your workspace</a>
          </p>
          {home && (
            <p>
              <a href={home}>Back to EziTrd home</a>
            </p>
          )}
        </div>
      </div>
    );
  }
  const name = branding?.companyName ?? '';
  return (
    <div className="split">
      <div className="split-brand">
        <div className="biglogo">
          {branding?.logoUrl ? <img src={branding.logoUrl} alt="" /> : name.charAt(0)}
        </div>
        <div>
          <div style={{ fontSize: 36, fontWeight: 600, lineHeight: 1.15, marginBottom: 12 }}>{name}</div>
          <div style={{ fontSize: 16, opacity: 0.9 }}>{host}</div>
        </div>
        <div style={{ fontSize: 14, opacity: 0.9, display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          <span>Powered by EziTrd</span>
          {home && (
            <a href={home} style={{ color: '#fff' }}>
              ← Back to EziTrd home
            </a>
          )}
        </div>
      </div>
      <div className="split-form">
        <LanguageSwitch languages={branding?.languages} />
        {children}
      </div>
    </div>
  );
}

/**
 * The landing page (D-147) lives on the main address: the workspace address without its first label
 * (abc.ezitrd.com -> ezitrd.com, abc.localhost:3000 -> localhost:3000). Empty when there is no label to drop.
 */
export function landingUrl(loc: { protocol: string; host: string }): string {
  const dot = loc.host.indexOf('.');
  if (dot <= 0) return '';
  return `${loc.protocol}//${loc.host.slice(dot + 1)}/`;
}

export function TenantNote() {
  return (
    <div style={{ fontSize: 12, color: '#5B6470', borderTop: '1px solid #E3E6EA', paddingTop: 16 }}>
      This workspace is separate from every other company on EziTrd. Your data is never shared with them.
    </div>
  );
}
