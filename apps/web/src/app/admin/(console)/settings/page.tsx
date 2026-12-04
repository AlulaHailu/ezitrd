'use client';
// Platform settings (D-153 step 5): VAT, rest day, grace length, public holidays. Owner only.
import { useEffect, useState } from 'react';
import { adminApi, AdminApiError } from '@/lib/admin-api';
import { ErrorNote, fmtDay, useAdminData } from '@/lib/admin-ui';

interface Settings {
  vatRegistered: boolean;
  vatNumber: string | null;
  vatFrom: string | null;
  vatRatePct: string;
  vatThreshold: string | null;
  restDay: number;
  graceWorkingDays: number;
  holidays: { day: string; name: string }[];
}
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export default function SettingsPage() {
  const { data, error, reload } = useAdminData<Settings>('/api/admin/settings');
  const [f, setF] = useState<Record<string, string> | null>(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [hDay, setHDay] = useState('');
  const [hName, setHName] = useState('');

  useEffect(() => {
    if (data)
      setF({
        vatRegistered: data.vatRegistered ? 'yes' : 'no',
        vatNumber: data.vatNumber ?? '',
        vatFrom: data.vatFrom ?? '',
        vatRatePct: data.vatRatePct,
        vatThreshold: data.vatThreshold ?? '',
        restDay: String(data.restDay),
        graceWorkingDays: String(data.graceWorkingDays),
      });
  }, [data]);

  async function run(fn: () => Promise<unknown>, done: string): Promise<boolean> {
    setMsg('');
    setErr('');
    try {
      await fn();
      setMsg(done);
      reload();
      return true;
    } catch (e) {
      setErr(e instanceof AdminApiError ? e.message : 'Something went wrong.');
      return false;
    }
  }
  const set = (k: string, v: string) => setF((p) => ({ ...p!, [k]: v }));

  return (
    <>
      <h1>Settings</h1>
      <ErrorNote error={error || err} />
      {msg && (
        <p role="status" className="muted">
          {msg}
        </p>
      )}
      {data && f && (
        <>
          <form
            className="adm-section"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void run(
                () =>
                  adminApi('/api/admin/settings', {
                    method: 'POST',
                    body: {
                      vatRegistered: f.vatRegistered === 'yes',
                      vatNumber: f.vatNumber!.trim() || null,
                      vatFrom: f.vatFrom || null,
                      vatRatePct: f.vatRatePct!.trim(),
                      vatThreshold: f.vatThreshold!.trim() || null,
                      restDay: Number(f.restDay),
                      graceWorkingDays: Number(f.graceWorkingDays),
                    },
                  }),
                'Settings saved.',
              );
            }}
          >
            <h2>VAT</h2>
            <label className="adm-field">
              <span>EziTrd is VAT-registered</span>
              <select value={f.vatRegistered} onChange={(e) => set('vatRegistered', e.target.value)}>
                <option value="no">No: no VAT is charged</option>
                <option value="yes">Yes: VAT is added on top of the price</option>
              </select>
            </label>
            <label className="adm-field">
              <span>VAT number</span>
              <input value={f.vatNumber} onChange={(e) => set('vatNumber', e.target.value)} />
            </label>
            <label className="adm-field">
              <span>VAT applies from (payments on or after this day)</span>
              <input type="date" value={f.vatFrom} onChange={(e) => set('vatFrom', e.target.value)} />
            </label>
            <label className="adm-field">
              <span>VAT rate (%)</span>
              <input
                inputMode="decimal"
                value={f.vatRatePct}
                onChange={(e) => set('vatRatePct', e.target.value)}
              />
            </label>
            <label className="adm-field">
              <span>
                VAT registration threshold (ETB, last 12 months; empty until the accountant confirms)
              </span>
              <input
                inputMode="decimal"
                value={f.vatThreshold}
                onChange={(e) => set('vatThreshold', e.target.value)}
              />
            </label>
            <h2>Late payment</h2>
            <label className="adm-field">
              <span>Weekly rest day</span>
              <select value={f.restDay} onChange={(e) => set('restDay', e.target.value)}>
                {DAYS.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <label className="adm-field">
              <span>Grace after a paid period ends (working days, then read-only)</span>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={30}
                value={f.graceWorkingDays}
                onChange={(e) => set('graceWorkingDays', e.target.value)}
              />
            </label>
            <button className="btn primary" type="submit">
              Save settings
            </button>
          </form>

          <div className="adm-section">
            <h2>Public holidays (do not count as working days)</h2>
            <table className="adm-table">
              <tbody>
                {data.holidays.map((h) => (
                  <tr key={h.day}>
                    <td>{fmtDay(h.day)}</td>
                    <td>{h.name}</td>
                    <td>
                      <button
                        className="btn small"
                        onClick={() =>
                          void run(
                            () =>
                              adminApi('/api/admin/settings/holidays/remove', {
                                method: 'POST',
                                body: { day: h.day },
                              }),
                            'Holiday removed.',
                          )
                        }
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
                {!data.holidays.length && (
                  <tr>
                    <td className="muted">No holidays entered.</td>
                  </tr>
                )}
              </tbody>
            </table>
            <form
              className="adm-filters"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void run(
                  () =>
                    adminApi('/api/admin/settings/holidays', {
                      method: 'POST',
                      body: { day: hDay, name: hName },
                    }),
                  'Holiday saved.',
                ).then((okay) => {
                  if (okay) {
                    setHDay('');
                    setHName('');
                  }
                });
              }}
            >
              <input
                type="date"
                aria-label="Holiday date"
                value={hDay}
                onChange={(e) => setHDay(e.target.value)}
              />
              <input
                placeholder="Name"
                aria-label="Holiday name"
                value={hName}
                onChange={(e) => setHName(e.target.value)}
              />
              <button className="btn small" type="submit">
                Add holiday
              </button>
            </form>
          </div>
        </>
      )}
    </>
  );
}
