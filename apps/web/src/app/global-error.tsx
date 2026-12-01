'use client';
// Last-resort in-app message when even the page frame fails (D-144). It replaces the root layout, so it brings
// its own <html> and styles.
import './globals.css';
import { t } from '@/lib/i18n';

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset(): void }) {
  return (
    <html lang="en">
      <body>
        <main className="content" style={{ margin: '40px auto' }}>
          <div className="card stack" role="alert" style={{ maxWidth: 560 }}>
            <h1 className="h" style={{ fontSize: 18 }}>
              {t('globalError.somethingWentWrong')}
            </h1>
            <p style={{ margin: 0 }}>{t('globalError.thePageCouldNotBe')}</p>
            <div className="row">
              <button type="button" className="btn primary" onClick={reset}>
                {t('globalError.tryAgain')}
              </button>
              <a className="btn" href="/">
                {t('globalError.startPage')}
              </a>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
