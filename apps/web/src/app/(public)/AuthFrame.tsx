'use client';
// The split sign-in layout from docs/mockups-source/Main.dc.html: brand panel left, form right.
// D-152: one address for every business, so before sign-in no business is known: the panel shows EziTrd itself.
// After sign-in the app shows the business's own name, colour and logo.
import type { ReactNode } from 'react';
import { usePublicInfo } from '@/lib/branding';
import { LanguageSwitch, t } from '@/lib/i18n';

export function AuthFrame({ children }: { children: ReactNode }) {
  const info = usePublicInfo();
  return (
    <div className="split">
      <div className="split-brand">
        <div className="biglogo">
          <img src="/site/assets/logo.svg" alt="" />
        </div>
        <div>
          <div style={{ fontSize: 36, fontWeight: 600, lineHeight: 1.15, marginBottom: 12 }}>EziTrd</div>
          <div style={{ fontSize: 16, opacity: 0.9 }}>{t('authFrame.tagline')}</div>
        </div>
        <div style={{ fontSize: 14, opacity: 0.9, display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          <a href="/" style={{ color: '#fff' }}>
            {t('authFrame.backToEzitrdHome2')}
          </a>
        </div>
      </div>
      <div className="split-form">
        <LanguageSwitch languages={info?.languages} />
        {children}
      </div>
    </div>
  );
}

export function TenantNote() {
  return (
    <div style={{ fontSize: 12, color: '#5B6470', borderTop: '1px solid #E3E6EA', paddingTop: 16 }}>
      {t('authFrame.thisWorkspaceIsSeparateFrom')}
    </div>
  );
}
