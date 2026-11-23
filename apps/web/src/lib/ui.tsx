'use client';
// Small helpers shared by the Phase 2 screens: error/notice messages, a labelled field, money display.
import { useState, type ReactNode } from 'react';
import { ApiError } from './api';

/** Turns an API error into one readable sentence, including the per-field messages of a 400. */
export function errorText(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Something went wrong.';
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

/** A label above its input. `grow` lets it share a .row with other fields. */
export function Field({
  label,
  children,
  grow = true,
  width,
}: {
  label: string;
  children: ReactNode;
  grow?: boolean;
  width?: number;
}) {
  return (
    <label className={grow ? 'grow' : ''} style={{ display: 'block', minWidth: width }}>
      <span className="lbl">{label}</span>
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

/** "" -> undefined, so an empty optional number field is simply not sent. */
export const orUndef = (s: string): string | undefined => (s.trim() === '' ? undefined : s.trim());

/** Whole number of days from a text input; "" -> undefined. */
export function days(s: string): number | undefined {
  const t = s.trim();
  return t === '' ? undefined : Number.parseInt(t, 10);
}
