'use client';
import { t } from '@/lib/i18n'; // In-app "page not found" (D-144). Also what a link to another company's record shows (404, docs/05).
export default function NotFound() {
  return (
    <main className="content" style={{ margin: '40px auto' }}>
      <div className="card stack" role="alert" style={{ maxWidth: 560 }}>
        <h1 className="h" style={{ fontSize: 18 }}>
          {t('notFound.pageNotFound')}
        </h1>
        <p style={{ margin: 0 }}>{t('notFound.thisPageDoesNotExist')}</p>
        <div className="row">
          <a className="btn primary" href="/dashboard">
            {t('notFound.goToTheDashboard')}
          </a>
        </div>
      </div>
    </main>
  );
}
