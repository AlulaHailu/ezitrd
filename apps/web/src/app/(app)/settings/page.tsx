'use client';
// Settings (settings.manage): company name, brand colour, logo (Phase 1); tax on/off and rates (Phase 2).
// Stock (Phase 3, D-92): backdating window and closed period. Preferences (D-110): calendar for dates.
// Q18 (DECIDED): no "negative stock" toggle in R1; negative stock is always blocked.
// Reminders (Phase 5) need reminders.manage, so a user with only that permission (Manager) sees only that section.
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { NoAccess } from '@/components/NoAccess';
import { api, ApiError, type Branding } from '@/lib/api';
import { BRANDING_CHANGED } from '@/lib/branding';
import { useSession } from '@/lib/session';
import { useLogo } from '@/lib/branding';
import { ExportSection } from './ExportSection';
import { PreferencesSection } from './PreferencesSection';
import { RemindersSection } from './RemindersSection';
import { SalesSection } from './SalesSection';
import { StockSection } from './StockSection';
import { SupportSection } from './SupportSection';
import { TaxSection } from './TaxSection';
import { t } from '@/lib/i18n';

export default function SettingsPage() {
  const { can } = useSession();
  const allowed = can('settings.manage');
  const reminders = can('reminders.manage');
  const [b, setB] = useState<Branding | null>(null);
  const logo = useLogo(b?.logoUrl);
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
        <h1>{t('settings.list.settings')}</h1>
        <RemindersSection />
      </>
    );

  async function run(action: () => Promise<Branding>, success: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      apply(await action());
      window.dispatchEvent(new Event(BRANDING_CHANGED)); // the side menu reloads name, colour and logo
      setNotice(success);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('common.somethingWentWrong'));
    } finally {
      setBusy(false);
    }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    void run(
      () => api<Branding>('/api/settings/branding', { method: 'PATCH', body: { companyName, brandColor } }),
      t('settings.list.saved'),
    );
  }

  function upload(file: File | undefined) {
    if (!file) return;
    const form = new FormData();
    form.append('file', file);
    void run(
      () => api<Branding>('/api/settings/logo', { method: 'POST', form }),
      t('settings.list.logoUpdated'),
    );
  }

  return (
    <>
      <h1>{t('settings.list.settings')}</h1>
      <div className="settings-layout">
        <SettingsMenu showReminders={reminders} />
        <div className="settings-body">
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

          <section id="company">
            <form className="card stack" onSubmit={save}>
              <h2 className="h">{t('settings.list.companyAndBranding')}</h2>
              <div className="row">
                <div className="grow">
                  <label className="lbl" htmlFor="cn">
                    {t('settings.list.companyName')}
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
                    {t('settings.list.brandColour')}
                  </label>
                  <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                    <input
                      id="bc"
                      type="color"
                      value={brandColor}
                      onChange={(e) => setBrandColor(e.target.value.toUpperCase())}
                      style={{
                        width: 44,
                        height: 40,
                        border: '1px solid #8a94a0',
                        borderRadius: 8,
                        padding: 2,
                      }}
                    />
                    <input
                      className="in"
                      style={{ width: 110 }}
                      value={brandColor}
                      aria-label={t('settings.list.brandColourHex')}
                      onChange={(e) => setBrandColor(e.target.value)}
                      pattern="#[0-9A-Fa-f]{6}"
                    />
                  </div>
                </div>
                <button className="btn primary" disabled={busy}>
                  {t('common.save')}
                </button>
              </div>
            </form>
          </section>

          <section id="logo">
            <div className="card stack">
              <h2 className="h">{t('settings.list.logo')}</h2>
              <div className="row" style={{ alignItems: 'center' }}>
                <div className="logo" style={{ width: 64, height: 64, borderRadius: 14, fontSize: 28 }}>
                  {logo ? <img src={logo} alt={t('settings.list.currentLogo')} /> : companyName.charAt(0)}
                </div>
                <label className="btn">
                  {t('settings.list.uploadPngOrJpegMax')}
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
                      void run(
                        () => api<Branding>('/api/settings/logo', { method: 'DELETE' }),
                        t('settings.list.logoRemoved'),
                      )
                    }
                  >
                    {t('settings.list.removeLogo')}
                  </button>
                )}
              </div>
            </div>
          </section>
          <section id="preferences">
            <PreferencesSection />
          </section>
          <section id="tax">
            <TaxSection />
          </section>
          <section id="stock">
            <StockSection />
          </section>
          <section id="sales">
            <SalesSection />
          </section>
          {reminders && (
            <section id="reminders">
              <RemindersSection />
            </section>
          )}
          <section id="data">
            <ExportSection />
          </section>
          <section id="support">
            <SupportSection />
          </section>
        </div>
      </div>
    </>
  );
}

const SECTIONS = () => [
  { id: 'company', label: t('settings.list.companyAndBranding') },
  { id: 'logo', label: t('settings.list.logo') },
  { id: 'preferences', label: t('settings.list.preferences') },
  { id: 'tax', label: t('common.tax') },
  { id: 'stock', label: t('common.stock') },
  { id: 'sales', label: t('common.sales') },
  { id: 'reminders', label: t('common.reminders') },
  { id: 'data', label: t('settings.list.yourData') },
  { id: 'support', label: t('settings.support.title') },
];

/** Side menu (owner's reference "Input 2"): every section stays on the page; the menu jumps to one and marks
 * the section at the top of the screen. */
function SettingsMenu({ showReminders }: { showReminders: boolean }) {
  const sections = useMemo(
    () => SECTIONS().filter((x) => x.id !== 'reminders' || showReminders),
    [showReminders],
  );
  const [active, setActive] = useState(sections[0]?.id ?? '');
  // The marked section is the last one whose top has passed under the header. At the bottom of the page the
  // last sections cannot reach the top, so a section the user clicked stays marked while it is on screen.
  useEffect(() => {
    function onScroll() {
      const tops = sections
        .map((x) => ({ id: x.id, top: document.getElementById(x.id)?.getBoundingClientRect().top }))
        .filter((x): x is { id: string; top: number } => x.top !== undefined);
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      setActive((cur) => {
        const curTop = tops.find((x) => x.id === cur)?.top;
        if (atBottom && curTop !== undefined && curTop < window.innerHeight) return cur;
        return tops.filter((x) => x.top <= 96).pop()?.id ?? tops[0]?.id ?? cur;
      });
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [sections]);
  return (
    <nav className="subnav no-print" aria-label={t('settings.list.settingsSections')}>
      {sections.map((x) => (
        <a
          key={x.id}
          href={`#${x.id}`}
          className={active === x.id ? 'active' : ''}
          aria-current={active === x.id ? 'true' : undefined}
          onClick={() => setActive(x.id)}
        >
          {x.label}
        </a>
      ))}
    </nav>
  );
}
