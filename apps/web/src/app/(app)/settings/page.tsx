'use client';
// Settings (settings.manage): company name, brand colour, logo (Phase 1); tax on/off and rates (Phase 2).
// Stock (Phase 3, D-92): backdating window and closed period. Preferences (D-110): calendar for dates.
// Q18 (DECIDED): no "negative stock" toggle in R1; negative stock is always blocked.
// Reminders (Phase 5) need reminders.manage, so a user with only that permission (Manager) sees only that section.
import { useEffect, useState, type FormEvent } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api, ApiError, type Branding } from '@/lib/api';
import { useSession } from '@/lib/session';
import { ExportSection } from './ExportSection';
import { PreferencesSection } from './PreferencesSection';
import { RemindersSection } from './RemindersSection';
import { SalesSection } from './SalesSection';
import { StockSection } from './StockSection';
import { TaxSection } from './TaxSection';

export default function SettingsPage() {
  const { can } = useSession();
  const allowed = can('settings.manage');
  const reminders = can('reminders.manage');
  const [b, setB] = useState<Branding | null>(null);
  const [companyName, setCompanyName] = useState('');
  const [brandColor, setBrandColor] = useState('#0F6E56');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  function apply(x: Branding) {
    setB(x);
    setCompanyName(x.companyName);
    setBrandColor(x.brandColor);
    document.documentElement.style.setProperty('--brand', x.brandColor);
  }

  useEffect(() => {
    if (allowed)
      api<Branding>('/api/settings/branding')
        .then(apply)
        .catch((e: ApiError) => setError(e.message));
  }, [allowed]);

  if (!allowed && !reminders) return <NoAccess />;
  if (!allowed)
    return (
      <>
        <h1>Settings</h1>
        <RemindersSection />
      </>
    );

  async function run(action: () => Promise<Branding>, success: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      apply(await action());
      setNotice(success);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    void run(
      () => api<Branding>('/api/settings/branding', { method: 'PATCH', body: { companyName, brandColor } }),
      'Saved.',
    );
  }

  function upload(file: File | undefined) {
    if (!file) return;
    const form = new FormData();
    form.append('file', file);
    void run(() => api<Branding>('/api/settings/logo', { method: 'POST', form }), 'Logo updated.');
  }

  return (
    <>
      <h1>Settings</h1>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}

      <form className="card stack" onSubmit={save}>
        <h2 className="h">Company and branding</h2>
        <div className="row">
          <div className="grow">
            <label className="lbl" htmlFor="cn">
              Company name
            </label>
            <input
              id="cn"
              className="in"
              required
              maxLength={120}
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
            />
          </div>
          <div>
            <label className="lbl" htmlFor="bc">
              Brand colour
            </label>
            <div className="row" style={{ gap: 8, alignItems: 'center' }}>
              <input
                id="bc"
                type="color"
                value={brandColor}
                onChange={(e) => setBrandColor(e.target.value.toUpperCase())}
                style={{ width: 44, height: 40, border: '1px solid #8a94a0', borderRadius: 8, padding: 2 }}
              />
              <input
                className="in"
                style={{ width: 110 }}
                value={brandColor}
                aria-label="Brand colour hex"
                onChange={(e) => setBrandColor(e.target.value)}
                pattern="#[0-9A-Fa-f]{6}"
              />
            </div>
          </div>
          <button className="btn primary" disabled={busy}>
            Save
          </button>
        </div>
        <div>
          <span className="lbl">Workspace address</span>
          <span>{typeof window !== 'undefined' ? window.location.host : ''}</span>
          <span className="muted"> — the address cannot be changed.</span>
        </div>
      </form>

      <div className="card stack">
        <h2 className="h">Logo</h2>
        <div className="row" style={{ alignItems: 'center' }}>
          <div className="logo" style={{ width: 64, height: 64, borderRadius: 14, fontSize: 28 }}>
            {b?.logoUrl ? <img src={b.logoUrl} alt="Current logo" /> : companyName.charAt(0)}
          </div>
          <label className="btn">
            Upload PNG or JPEG (max 1 MB)
            <input
              type="file"
              accept="image/png,image/jpeg"
              hidden
              onChange={(e) => upload(e.target.files?.[0])}
            />
          </label>
          {b?.logoUrl && (
            <button
              className="btn"
              disabled={busy}
              onClick={() =>
                void run(() => api<Branding>('/api/settings/logo', { method: 'DELETE' }), 'Logo removed.')
              }
            >
              Remove logo
            </button>
          )}
        </div>
      </div>
      <PreferencesSection />
      <TaxSection />
      <StockSection />
      <SalesSection />
      {reminders && <RemindersSection />}
      <ExportSection />
    </>
  );
}
