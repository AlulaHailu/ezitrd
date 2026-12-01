'use client';
// Reminders (Phase 5, D-137): open reminders this user may see (by permission and the rule's in-app setting).
// A reminder disappears by itself when its condition is gone (paid, restocked, delivered); "Mark read" only
// changes this user's view. The list is brought up to date by the scheduled job (every few minutes).
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { DateText } from '@/lib/dates';
import { NOTIFICATIONS_CHANGED } from '@/lib/notifications';
import { Alerts, errorText, useAction } from '@/lib/ui';
import { t } from '@/lib/i18n';

interface Notification {
  id: string;
  kind: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  body: string | null;
  entityType: string | null;
  entityId: string | null;
  createdAt: string;
  read: boolean;
}

const LINKS: Record<string, (id: string) => string> = {
  sale: (id) => `/sales/${id}`,
  purchase: (id) => `/purchases/${id}`,
  purchase_order: (id) => `/purchase-orders/${id}`,
  item: (id) => `/items/${id}`,
};
const SEVERITY_PILL = { critical: 'bad', warning: 'warn', info: 'info' } as const;
const SEVERITY_LABEL = () =>
  ({
    critical: t('notifications.list.urgent'),
    warning: t('notifications.list.attention'),
    info: t('notifications.list.comingUp'),
  }) as const;

export default function NotificationsPage() {
  const act = useAction();
  const { setError } = act;
  const [list, setList] = useState<Notification[] | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);

  const load = useCallback(() => {
    api<{ notifications: Notification[] }>(`/api/notifications${unreadOnly ? '?unread=true' : ''}`)
      .then((r) => setList(r.notifications))
      .catch((e) => setError(errorText(e)));
  }, [unreadOnly, setError]);
  useEffect(load, [load]);

  async function mark(url: string) {
    if (await act.run(() => api(url, { method: 'POST', body: {} }))) {
      window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
      load();
    }
  }

  const unread = list?.filter((n) => !n.read).length ?? 0;
  return (
    <div className="stack">
      <div className="head">
        <h1>{t('common.reminders')}</h1>
        <div className="row" style={{ alignItems: 'center' }}>
          <label className="check">
            <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} />
            {t('notifications.list.unreadOnly')}
          </label>
          <button
            className="btn"
            disabled={act.busy || unread === 0}
            onClick={() => void mark('/api/notifications/read-all')}
          >
            {t('notifications.list.markAllRead')}
          </button>
        </div>
      </div>
      <Alerts error={act.error} notice="" />
      <div className="card">
        {!list && <p className="muted">{t('common.loading')}</p>}
        {list && list.length === 0 && (
          <p className="muted">{t('notifications.list.noRemindersEverythingIsUp')}</p>
        )}
        {list && list.length > 0 && (
          <ul className="notes">
            {list.map((n) => (
              <li key={n.id} className={n.read ? 'read' : ''}>
                <span className={`pill ${SEVERITY_PILL[n.severity]}`}>{SEVERITY_LABEL()[n.severity]}</span>
                <div className="grow">
                  <div className="t">
                    {n.entityType && n.entityId && LINKS[n.entityType] ? (
                      <a className="link" href={LINKS[n.entityType]!(n.entityId)}>
                        {n.title}
                      </a>
                    ) : (
                      n.title
                    )}
                  </div>
                  {n.body && <div className="muted">{n.body}</div>}
                  <div className="muted small">
                    {t('notifications.list.since')} <DateText value={n.createdAt} time />
                  </div>
                </div>
                {!n.read && (
                  <button
                    className="btn small"
                    disabled={act.busy}
                    onClick={() => void mark(`/api/notifications/${n.id}/read`)}
                  >
                    {t('notifications.list.markRead')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
