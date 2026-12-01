'use client';
import { t } from '@/lib/i18n';

export function NoAccess() {
  return (
    <div className="card stack">
      <h1>{t('noAccess.noAccess')}</h1>
      <p className="muted" style={{ margin: 0 }}>
        {t('noAccess.yourRoleDoesNotAllow')}
      </p>
    </div>
  );
}
