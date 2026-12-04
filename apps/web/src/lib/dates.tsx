'use client';
// Dates on screens (D-04, D-110). The API always sends and receives Gregorian 'YYYY-MM-DD'. When the tenant
// picks the Ethiopian calendar (Settings -> Preferences), every date is SHOWN as 'Meskerem 1, 2017' and
// ENTERED with day / month / year lists; this file converts both ways with the converter in
// packages/shared/src/ethiopic.ts. Every screen shows dates through DateText / fmtDate / fmtDateTime and
// takes them through DateInput, so the choice applies everywhere at once.
// Times stay on the international 24-hour clock (no Ethiopian 6-hour offset) - D-110.
import {
  daysInEthiopianMonth,
  ethiopianMonthNames,
  formatEthiopian,
  toEthiopian,
  toGregorian,
  type Language,
} from '@ezitrd/shared';
import { useEffect, useState } from 'react';
import { currentLanguage, useLanguage, t } from './i18n';
import { useSession } from './session';

export type Calendar = 'gregorian' | 'ethiopian';

export function useCalendar(): Calendar {
  return useSession().session?.calendar ?? 'gregorian';
}

const pad = (n: number) => String(n).padStart(2, '0');

/** A timestamp ('2026-11-23T08:15:00Z') -> its date in the browser's time zone, 'YYYY-MM-DD'. */
function localIsoDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 'YYYY-MM-DD' (or a full timestamp) -> text in the chosen calendar. Empty -> '—'.
 *  D-149: Ethiopian month names follow the screen language; Gregorian dates stay 'YYYY-MM-DD' in both. */
export function fmtDate(
  value: string | null | undefined,
  cal: Calendar,
  lang: Language = currentLanguage(),
): string {
  if (!value) return '—';
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : localIsoDate(new Date(value));
  return cal === 'ethiopian' ? formatEthiopian(iso, lang) : iso;
}

/** A timestamp -> 'date HH:MM' in the browser's time zone, the date in the chosen calendar. */
export function fmtDateTime(
  value: string | null | undefined,
  cal: Calendar,
  lang: Language = currentLanguage(),
): string {
  if (!value) return '—';
  const d = new Date(value);
  return `${fmtDate(localIsoDate(d), cal, lang)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function DateText({ value, time = false }: { value: string | null | undefined; time?: boolean }) {
  const cal = useCalendar();
  const { language } = useLanguage();
  return <>{time ? fmtDateTime(value, cal, language) : fmtDate(value, cal, language)}</>;
}

interface DateInputProps {
  /** Gregorian 'YYYY-MM-DD', or '' for no date. */
  value: string;
  onChange: (iso: string) => void;
  /** Names the day / month / year lists for screen readers and tests ("Purchase date day", ...). */
  label: string;
  required?: boolean;
  small?: boolean;
}

/** One date field: the browser's date picker for Gregorian, three lists for Ethiopian. */
export function DateInput(props: DateInputProps) {
  const cal = useCalendar();
  if (cal === 'ethiopian') return <EthiopianDateInput {...props} />;
  return (
    <input
      className={props.small ? 'in sm' : 'in'}
      type="date"
      aria-label={props.label}
      required={props.required}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
    />
  );
}

interface Parts {
  y: string;
  m: string;
  d: string;
}
const NO_PARTS: Parts = { y: '', m: '', d: '' };

function partsOf(iso: string): Parts {
  if (!iso) return NO_PARTS;
  try {
    const e = toEthiopian(iso);
    return { y: String(e.year), m: String(e.month), d: String(e.day) };
  } catch {
    return NO_PARTS;
  }
}

/** All three chosen -> Gregorian 'YYYY-MM-DD'; anything missing -> ''. */
function isoOf(p: Parts): string {
  if (!p.y || !p.m || !p.d) return '';
  return toGregorian({ year: Number(p.y), month: Number(p.m), day: Number(p.d) });
}

function EthiopianDateInput({ value, onChange, label, required, small }: DateInputProps) {
  const monthNames = ethiopianMonthNames(useLanguage().language);
  const [parts, setParts] = useState<Parts>(() => partsOf(value));
  // The screen may replace the value (a document loads, "today" is filled in): follow it. While the user is
  // half-way through choosing (value '' and some lists set) nothing changes.
  useEffect(() => {
    if (value !== isoOf(parts)) setParts(partsOf(value));
  }, [value]);

  function set(key: keyof Parts, v: string) {
    const next = { ...parts, [key]: v };
    // Pagume has 5 or 6 days: changing the month or year can shorten it, so the day moves to the last one.
    if (next.y && next.m && next.d) {
      const max = daysInEthiopianMonth(Number(next.y), Number(next.m));
      if (Number(next.d) > max) next.d = String(max);
    }
    setParts(next);
    onChange(isoOf(next));
  }

  const thisYear = toEthiopian(localIsoDate(new Date())).year;
  const chosenYear = Number(parts.y) || thisYear;
  const years: number[] = [];
  for (let y = Math.min(thisYear - 30, chosenYear); y <= Math.max(thisYear + 5, chosenYear); y++)
    years.push(y);
  const days = parts.y && parts.m ? daysInEthiopianMonth(Number(parts.y), Number(parts.m)) : 30;
  const cls = small ? 'in sm' : 'in';
  const iso = isoOf(parts);

  return (
    <span style={{ display: 'block', position: 'relative' }}>
      <span style={{ display: 'flex', gap: 4 }}>
        <select
          className={cls}
          style={{ width: 78 }}
          aria-label={t('dates.day', { label })}
          required={required}
          value={parts.d}
          onChange={(e) => set('d', e.target.value)}
        >
          <option value="">{t('dates.day2')}</option>
          {Array.from({ length: days }, (_, i) => (
            <option key={i + 1} value={String(i + 1)}>
              {i + 1}
            </option>
          ))}
        </select>
        <select
          className={cls}
          style={{ width: 132 }}
          aria-label={t('dates.month', { label })}
          required={required}
          value={parts.m}
          onChange={(e) => set('m', e.target.value)}
        >
          <option value="">{t('dates.month2')}</option>
          {monthNames.map((name, i) => (
            <option key={name} value={String(i + 1)}>
              {name}
            </option>
          ))}
        </select>
        <select
          className={cls}
          style={{ width: 98 }}
          aria-label={t('dates.year', { label })}
          required={required}
          value={parts.y}
          onChange={(e) => set('y', e.target.value)}
        >
          <option value="">{t('dates.year2')}</option>
          {years.map((y) => (
            <option key={y} value={String(y)}>
              {y}
            </option>
          ))}
        </select>
      </span>
      {iso && (
        // Out of the layout flow, so the field lines up with its neighbours in a row.
        <span
          className="muted date-eq"
          style={{ fontSize: 12, position: 'absolute', top: '100%', left: 0, whiteSpace: 'nowrap' }}
          data-testid="gregorian-equivalent"
        >
          {t('dates.gregorian', { iso })}
        </span>
      )}
    </span>
  );
}
