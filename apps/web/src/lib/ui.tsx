'use client';
// Small helpers shared by the Phase 2 screens: error/notice messages, a labelled field, money display.
import { useState, type ReactNode } from 'react';
import { ApiError } from './api';
import { t } from './i18n';

/** Turns an API error into one readable sentence, including the per-field messages of a 400. */
export function errorText(e: unknown): string {
  if (!(e instanceof ApiError)) return t('common.somethingWentWrong');
  const d = e.details as { formErrors?: string[]; fieldErrors?: Record<string, string[]> } | undefined;
  const parts = [...(d?.formErrors ?? [])];
  for (const [field, msgs] of Object.entries(d?.fieldErrors ?? {}))
    parts.push(`${field}: ${msgs.join(', ')}`);
  return parts.length ? `${e.message}: ${parts.join('; ')}` : e.message;
}

/** One action at a time with an error or success message. `run` returns true when the action worked. */
export function useAction() {
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<unknown>, success?: string): Promise<boolean> {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
      if (success) setNotice(success);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { error, notice, busy, run, setError, setNotice };
}

export function Alerts({ error, notice }: { error: string; notice: string }) {
  return (
    <>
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
    </>
  );
}

/** A label above its input. `grow` lets it share a .row with other fields. `required` adds a red "*" (owner's
 * reference "Input 3"); it is hidden from screen readers, which hear "required" from the input itself. */
export function Field({
  label,
  children,
  grow = true,
  width,
  required = false,
}: {
  label: string;
  children: ReactNode;
  grow?: boolean;
  width?: number;
  required?: boolean;
}) {
  return (
    <label className={grow ? 'grow' : ''} style={{ display: 'block', minWidth: width }}>
      <span className="lbl">
        {label}
        {required && (
          <span className="req" aria-hidden="true">
            *
          </span>
        )}
      </span>
      {children}
    </label>
  );
}

/**
 * Money arrives as a string ("2100.50"). Thousands separators are added with string operations only, never by
 * converting to a JS number (CLAUDE.md: no floats for money).
 */
export function fmtMoney(s: string | null | undefined): string {
  if (s === null || s === undefined || s === '') return '—';
  const [int, frac = ''] = s.split('.');
  const grouped = int!.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${grouped}.${frac.padEnd(2, '0').slice(0, 2)}`;
}

/**
 * A stored decimal ("8.5000", "100.000000") without the extra trailing zeros, keeping at least `minDp` decimals:
 * trimDec("8.5000", 2) = "8.50", trimDec("8.5050", 2) = "8.505", trimDec("15.0000") = "15". String operations only,
 * nothing is rounded or lost. Used to prefill inputs.
 */
export function trimDec(s: string, minDp = 0): string {
  if (!s.includes('.')) return minDp > 0 ? `${s}.${'0'.repeat(minDp)}` : s;
  const [int, frac = ''] = s.split('.');
  let f = frac.replace(/0+$/, '');
  if (f.length < minDp) f = f.padEnd(minDp, '0');
  return f === '' ? int! : `${int}.${f}`;
}

/** Like trimDec, with thousands separators, for showing unit prices, rates and percentages. */
export function fmtDec(s: string | null | undefined, minDp = 0): string {
  if (s === null || s === undefined || s === '') return '—';
  const [int, frac] = trimDec(s, minDp).split('.');
  const grouped = int!.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac === undefined ? grouped : `${grouped}.${frac}`;
}

/** "" -> undefined, so an empty optional number field is simply not sent. */
export const orUndef = (s: string): string | undefined => (s.trim() === '' ? undefined : s.trim());

/** Whole number of days from a text input; "" -> undefined. */
export function days(s: string): number | undefined {
  const v = s.trim();
  return v === '' ? undefined : Number.parseInt(v, 10);
}
