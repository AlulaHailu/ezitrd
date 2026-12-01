'use client';
// In-app message when a signed-in page fails unexpectedly (D-144), instead of the browser's blank
// "Application error" screen. The menu and header stay; "Try again" re-renders the page.
import { useEffect } from 'react';
import { t } from '@/lib/i18n';

export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset(): void }) {
  useEffect(() => console.error(error), [error]);
  return (
    <div className="card stack" role="alert" style={{ maxWidth: 560 }}>
      <h1 className="h" style={{ fontSize: 18 }}>
        {t('error.thisPageCouldNotBe')}
      </h1>
      <p style={{ margin: 0 }}>{t('error.somethingWentWrongWhileShowing')}</p>
      {error.digest && (
        <p className="muted" style={{ margin: 0, fontSize: 12 }}>
          {t('error.reference', { digest: error.digest })}
        </p>
      )}
      <div className="row">
        <button type="button" className="btn primary" onClick={reset}>
          {t('error.tryAgain')}
        </button>
        <a className="btn" href="/dashboard">
          {t('error.goToTheDashboard')}
        </a>
      </div>
    </div>
  );
}
