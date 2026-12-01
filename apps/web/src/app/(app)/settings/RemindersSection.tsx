'use client';
// Settings -> Reminders (reminders.manage, Phase 5): per reminder, on/off, shown in the app, included in the daily
// email digest (D-138), and for due-date reminders how many days before the due date they start. SMS comes in
// release 1.1 (D-50). Turning a reminder off clears its open reminders at once.
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { Alerts, errorText, useAction } from '@/lib/ui';
import { t } from '@/lib/i18n';

interface Rule {
  kind: string;
  isActive: boolean;
  inApp: boolean;
  email: boolean;
  daysBeforeDue?: number;
}

const LABELS = (): Record<string, { name: string; help: string }> => ({
  cash_collection: {
    name: t('settings.reminders.kindCashCollection'),
    help: t('settings.reminders.customerInvoicesDueSoonOr'),
  },
  payable_due: {
    name: t('settings.reminders.kindPayableDue'),
    help: t('settings.reminders.purchasesToPaySoonOr'),
  },
  min_stock: { name: t('settings.reminders.kindMinStock'), help: t('settings.reminders.itemsAtOrBelowThe') },
  out_of_stock: {
    name: t('settings.reminders.kindOutOfStock'),
    help: t('settings.reminders.nothingLeftOfAnItem'),
  },
  po_overdue: {
    name: t('settings.reminders.kindPoOverdue'),
    help: t('settings.reminders.sentOrdersPastTheirExpected'),
  },
});

export function RemindersSection() {
  const act = useAction();
  const { setError } = act;
  const [rules, setRules] = useState<Rule[] | null>(null);

  useEffect(() => {
    api<{ rules: Rule[] }>('/api/settings/reminders')
      .then((r) => setRules(r.rules))
      .catch((e) => setError(errorText(e)));
  }, [setError]);

  const change = (kind: string, patch: Partial<Rule>) =>
    setRules((rs) => rs?.map((r) => (r.kind === kind ? { ...r, ...patch } : r)) ?? null);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!rules) return;
    await act.run(async () => {
      const r = await api<{ rules: Rule[] }>('/api/settings/reminders', { method: 'PATCH', body: { rules } });
      setRules(r.rules);
    }, t('settings.reminders.reminderSettingsSaved'));
  }

  return (
    <form className="card stack" onSubmit={save}>
      <h2 className="h">{t('common.reminders')}</h2>
      <Alerts error={act.error} notice={act.notice} />
      <p className="muted" style={{ margin: 0 }}>
        {t('settings.reminders.theDailyEmailGoesTo')}
      </p>
      {rules && (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('settings.reminders.reminder')}</th>
                <th>{t('settings.reminders.on')}</th>
                <th>{t('settings.reminders.inTheApp')}</th>
                <th>{t('settings.reminders.dailyEmail')}</th>
                <th>{t('settings.reminders.startBeforeDueDate')}</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => {
                const l = LABELS()[r.kind] ?? { name: r.kind, help: '' };
                return (
                  <tr key={r.kind} className={r.isActive ? '' : 'dim'}>
                    <td>
                      {l.name}
                      <div className="muted small">{l.help}</div>
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={t('settings.reminders.on2', { name: l.name })}
                        checked={r.isActive}
                        onChange={(e) => change(r.kind, { isActive: e.target.checked })}
                      />
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={t('settings.reminders.inTheApp2', { name: l.name })}
                        checked={r.inApp}
                        disabled={!r.isActive}
                        onChange={(e) => change(r.kind, { inApp: e.target.checked })}
                      />
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={t('settings.reminders.dailyEmail2', { name: l.name })}
                        checked={r.email}
                        disabled={!r.isActive}
                        onChange={(e) => change(r.kind, { email: e.target.checked })}
                      />
                    </td>
                    <td>
                      {r.daysBeforeDue !== undefined ? (
                        <span className="row" style={{ alignItems: 'center', gap: 6 }}>
                          <input
                            className="in sm"
                            style={{ width: 70 }}
                            type="number"
                            min={0}
                            max={60}
                            aria-label={t('settings.reminders.daysBeforeDueDate', { name: l.name })}
                            value={r.daysBeforeDue}
                            disabled={!r.isActive}
                            onChange={(e) =>
                              change(r.kind, {
                                daysBeforeDue: Math.max(0, Math.min(60, parseInt(e.target.value || '0', 10))),
                              })
                            }
                          />
                          {t('settings.reminders.days')}
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div>
        <button className="btn primary" disabled={act.busy || !rules}>
          {t('common.save')}
        </button>
      </div>
    </form>
  );
}
