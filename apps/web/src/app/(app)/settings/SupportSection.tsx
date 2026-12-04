'use client';
// Settings -> Support access (settings.manage), D-153 step 7: let EziTrd support see the data for 24 hours,
// read-only; end it at any time; see every page support opened.
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/dates';
import { t } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { SUPPORT_ACCESS_CHANGED } from '@/lib/support';
import { Alerts, errorText } from '@/lib/ui';

interface Status {
  grant: {
    id: string;
    reason: string | null;
    grantedAt: string;
    until: string;
    grantedBy: string | null;
  } | null;
  log: { staffName: string; path: string; at: string }[];
}

/** Calls every screen makes on its own (who am I, the reminder count, the logo): still logged on the server, but not
 *  what the Admin wants to read here. */
const BACKGROUND = new Set(['/api/me', '/api/notifications/count', '/api/branding/logo']);

/** The pages support opened, newest first: background calls left out, the same screen opened again in a row shown once. */
function pagesOf(log: Status['log']): Status['log'] {
  const out: Status['log'] = [];
  for (const l of log) {
    if (BACKGROUND.has(l.path)) continue;
    const prev = out[out.length - 1];
    if (prev && screenOf(prev.path) === screenOf(l.path) && prev.staffName === l.staffName) continue;
    out.push(l);
  }
  return out;
}

/** "/api/items/…" -> "items": the part of the address that names the screen. */
function screenOf(path: string): string {
  const part = path.replace(/^\/api\//, '').split('/')[0] ?? '';
  return part || path;
}

export function SupportSection() {
  const { session } = useSession();
  const cal = session?.calendar ?? 'gregorian';
  const [status, setStatus] = useState<Status | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(() => {
    api<Status>('/api/settings/support-access')
      .then(setStatus)
      .catch((e) => setError(errorText(e)));
  }, []);
  useEffect(load, [load]);

  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
      setNotice(done);
      load();
      window.dispatchEvent(new Event(SUPPORT_ACCESS_CHANGED));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const g = status?.grant ?? null;
  const pages = status ? pagesOf(status.log) : [];
  return (
    <div className="card stack">
      <h2 className="h">{t('settings.support.title')}</h2>
      <p className="muted">{t('settings.support.explain')}</p>
      {g ? (
        <div className="stack">
          <p style={{ margin: 0 }}>
            <strong>{t('settings.support.openUntil', { until: fmtDateTime(g.until, cal) })}</strong>
            {g.reason ? ` — ${g.reason}` : ''}
          </p>
          <div className="row">
            <button
              className="btn"
              disabled={busy}
              onClick={() =>
                void run(
                  () => api('/api/settings/support-access/end', { method: 'POST' }),
                  t('settings.support.ended'),
                )
              }
            >
              {t('settings.support.endNow')}
            </button>
          </div>
        </div>
      ) : (
        <div className="stack">
          <label>
            <span className="lbl">{t('settings.support.whatIsTheProblem')}</span>
            <input
              className="in"
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <div className="row">
            <button
              className="btn primary"
              disabled={busy || !status}
              onClick={() =>
                void run(
                  () =>
                    api('/api/settings/support-access', {
                      method: 'POST',
                      body: reason.trim() ? { reason: reason.trim() } : {},
                    }).then(() => setReason('')),
                  t('settings.support.granted'),
                )
              }
            >
              {t('settings.support.allow24h')}
            </button>
          </div>
        </div>
      )}
      <Alerts error={error} notice={notice} />
      <h3 className="h" style={{ fontSize: 15 }}>
        {t('settings.support.whatSupportOpened')}
      </h3>
      {status && pages.length === 0 ? (
        <p className="muted">{t('settings.support.nothingOpened')}</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>{t('settings.support.when')}</th>
              <th>{t('settings.support.who')}</th>
              <th>{t('settings.support.screen')}</th>
            </tr>
          </thead>
          <tbody>
            {pages.map((l, i) => (
              <tr key={i}>
                <td>{fmtDateTime(l.at, cal)}</td>
                <td>{l.staffName}</td>
                <td>
                  <code>{screenOf(l.path)}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
