'use client';
// D-153 step 7: the console opens /support-view#<token> in a new tab. The token (in the fragment, so it is never sent
// to a server or written in a log) is kept in this tab's sessionStorage and the tab goes to the business's screens,
// read-only. Without a token (view ended, link reused) this page says so.
import { useEffect, useState } from 'react';
import { beginSupportView } from '@/lib/api';
import { t } from '@/lib/i18n';

export default function SupportViewPage() {
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    const token = window.location.hash.slice(1);
    if (token.length > 20) {
      beginSupportView(token);
      window.history.replaceState(null, '', '/support-view');
      window.location.replace('/dashboard');
    } else setEnded(true);
  }, []);
  if (!ended) return <main className="content muted">{t('common.loading')}</main>;
  return (
    <main className="content" style={{ margin: '40px auto' }}>
      <div className="card stack" role="alert" style={{ maxWidth: 560 }}>
        <h1 className="h" style={{ fontSize: 18 }}>
          {t('supportView.ended')}
        </h1>
        <p style={{ margin: 0 }}>{t('supportView.openAgainFromConsole')}</p>
        <div className="row">
          <a className="btn" href="/admin">
            {t('supportView.goToConsole')}
          </a>
        </div>
      </div>
    </main>
  );
}
