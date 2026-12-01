'use client';
// In-app form messages (D-144). The forms keep their simple HTML checks (required, min, type="email"...), but the
// browser's own bubble ("Please fill out this field") never shows: the `invalid` event is cancelled here, once for
// the whole app, and the same check is shown as an in-app message under the field, in the app's words. The field
// gets aria-invalid (red border) until its value is valid; the message goes when the field is fixed, after a few
// seconds, or on the next page. The form is still not sent while a field is invalid.
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { t } from '@/lib/i18n';

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const HIDE_AFTER_MS = 7000;

function labelOf(el: Field): string {
  const fromLabel =
    el.closest('label')?.querySelector('.lbl')?.textContent ??
    el.labels?.[0]?.textContent ??
    el.getAttribute('aria-label') ??
    '';
  return fromLabel
    .replace(/\(required\)/i, '')
    .replace(/[:*]\s*$/, '')
    .trim();
}

function decimalsOf(step: string): number | null {
  if (!step || step === 'any') return null;
  const dot = step.indexOf('.');
  return dot < 0 ? 0 : step.length - dot - 1;
}

/** The app's sentence for the first problem of a field (same checks as the browser, our words). */
export function messageFor(el: Field): string {
  const v = el.validity;
  const label = labelOf(el);
  const it = label || t('formCheck.thisField');
  if (v.valueMissing) {
    if (el instanceof HTMLInputElement && el.type === 'checkbox') return t('formCheck.tickThisBoxToContinue');
    if (el instanceof HTMLSelectElement)
      return label ? t('formCheck.choose', { label: label.toLowerCase() }) : t('formCheck.chooseOne');
    return `${it} is required.`;
  }
  if (v.typeMismatch) {
    if (el.type === 'email') return t('formCheck.enterAnEmailAddressLike');
    if (el.type === 'url') return t('formCheck.enterAWebAddressLike');
    return t('formCheck.isNotInTheRight', { it });
  }
  if (v.badInput)
    return el.type === 'number' ? t('formCheck.enterANumber') : t('formCheck.isNotComplete', { it });
  const input = el as HTMLInputElement;
  if (v.rangeUnderflow) return `${it} must be ${input.min} or more.`;
  if (v.rangeOverflow) return `${it} must be ${input.max} or less.`;
  if (v.stepMismatch) {
    const dp = decimalsOf(input.step);
    if (dp === 0) return t('formCheck.mustBeAWholeNumber', { it });
    if (dp !== null) return `${it}: use at most ${dp} decimal place${dp === 1 ? '' : 's'}.`;
    return t('formCheck.isNotAnAllowedValue', { it });
  }
  if (v.tooShort) return `${it}: use at least ${input.minLength} characters (now ${input.value.length}).`;
  if (v.tooLong) return `${it}: use at most ${input.maxLength} characters.`;
  if (v.patternMismatch) return el.title || t('formCheck.isNotInTheRight', { it });
  return el.validationMessage || t('formCheck.isNotValid', { it });
}

export function FormCheck() {
  const path = usePathname();
  const [msg, setMsg] = useState<{ text: string; top: number; left: number } | null>(null);
  const target = useRef<Field | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    let shownThisRound = false;

    const place = () => {
      const el = target.current;
      if (!el || !el.isConnected) return setMsg(null);
      const r = el.getBoundingClientRect();
      setMsg((m) => (m ? { ...m, top: r.bottom + 6, left: Math.max(8, r.left) } : m));
    };
    const hide = () => {
      target.current = null;
      clearTimeout(timer.current);
      setMsg(null);
    };

    function onInvalid(e: Event) {
      const el = e.target as Field;
      e.preventDefault(); // no browser bubble
      el.setAttribute('aria-invalid', 'true');
      // One submit fires `invalid` for every bad field; the message goes to the first one only.
      if (shownThisRound) return;
      shownThisRound = true;
      setTimeout(() => (shownThisRound = false), 0);
      target.current = el;
      el.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
      el.focus({ preventScroll: true });
      const r = el.getBoundingClientRect();
      setMsg({ text: messageFor(el), top: r.bottom + 6, left: Math.max(8, r.left) });
      clearTimeout(timer.current);
      timer.current = setTimeout(hide, HIDE_AFTER_MS);
    }

    function onEdit(e: Event) {
      const el = e.target as Field;
      if (!el.validity || el.getAttribute('aria-invalid') !== 'true') return;
      if (el.validity.valid) {
        el.removeAttribute('aria-invalid');
        if (el === target.current) hide();
      } else if (el === target.current) {
        setMsg((m) => (m ? { ...m, text: messageFor(el) } : m));
      }
    }

    document.addEventListener('invalid', onInvalid, true);
    document.addEventListener('input', onEdit, true);
    document.addEventListener('change', onEdit, true);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('invalid', onInvalid, true);
      document.removeEventListener('input', onEdit, true);
      document.removeEventListener('change', onEdit, true);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      clearTimeout(timer.current);
    };
  }, []);

  // A new page: the old message no longer belongs to anything.
  useEffect(() => {
    target.current = null;
    setMsg(null);
  }, [path]);

  if (!msg) return null;
  return (
    <div className="form-check" role="alert" style={{ top: msg.top, left: msg.left }}>
      {msg.text}
    </div>
  );
}
