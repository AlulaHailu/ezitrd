'use client';
// Settings -> Preferences (settings.manage), D-04 / D-110: the calendar every screen uses for dates. Dates are
// always stored as Gregorian; this changes only how they are shown and entered, for every user of the company.
import { useEffect, useState, type FormEvent } from 'react';
import { api, refreshSession } from '@/lib/api';
import { fmtDate, type Calendar } from '@/lib/dates';
import { Alerts, errorText, useAction } from '@/lib/ui';
import { today } from '@/lib/docs';
import { t } from '@/lib/i18n';

export function PreferencesSection() {
  const act = useAction();
  const { setError } = act;
  const [calendar, setCalendar] = useState<Calendar | null>(null);

  useEffect(() => {
    api<{ calendar: Calendar }>('/api/settings/preferences')
      .then((p) => setCalendar(p.calendar))
      .catch((e) => setError(errorText(e)));
  }, [setError]);

  async function save(e: FormEvent) {
    e.preventDefault();
    const ok = await act.run(
      () => api('/api/settings/preferences', { method: 'PATCH', body: { calendar } }),
      t('settings.preferences.preferencesSaved'),
    );
    // The session carries the calendar; refreshing it makes every screen switch now, without signing in again.
    if (ok) await refreshSession();
  }

  if (calendar === null) return null;
  const now = today();
  return (
    <form className="card stack" onSubmit={save}>
      <h2 className="h">{t('settings.preferences.preferences')}</h2>
      <Alerts error={act.error} notice={act.notice} />
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="lbl">{t('settings.preferences.calendarForDates')}</legend>
        <label style={{ display: 'block' }}>
          <input
            type="radio"
            name="calendar"
            checked={calendar === 'gregorian'}
            onChange={() => setCalendar('gregorian')}
          />{' '}
          {t('settings.preferences.gregorianInternationalTodayIs', { now: fmtDate(now, 'gregorian') })}
        </label>
        <label style={{ display: 'block' }}>
          <input
            type="radio"
            name="calendar"
            checked={calendar === 'ethiopian'}
            onChange={() => setCalendar('ethiopian')}
          />{' '}
          {t('settings.preferences.ethiopianTodayIs', { now: fmtDate(now, 'ethiopian') })}
        </label>
      </fieldset>
      <p className="muted" style={{ margin: 0 }}>
        {t('settings.preferences.appliesToEveryUserOf')}
      </p>
      <div>
        <button className="btn primary" disabled={act.busy}>
          {t('common.save')}
        </button>
      </div>
    </form>
  );
}
