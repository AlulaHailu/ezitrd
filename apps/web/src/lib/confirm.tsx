'use client';
// In-app confirmation box (D-144): replaces the browser's window.confirm(), which looks like a browser warning,
// cannot be styled and blocks the whole tab. Usage:
//   const ask = useConfirm();
//   if (!(await ask({ title: 'Discard this draft?', confirmLabel: 'Discard draft', danger: true }))) return;
// One box at a time. Escape or clicking outside = the safe answer (cancel). Focus starts on the safe button for
// a dangerous action, on the confirm button otherwise, stays inside the box (Tab cycles) and goes back to where
// it was when the box closes.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { t } from './i18n';

export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Red confirm button; focus starts on the cancel button. */
  danger?: boolean;
}

type Ask = (o: ConfirmOptions) => Promise<boolean>;
const Ctx = createContext<Ask | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [req, setReq] = useState<(ConfirmOptions & { resolve(ok: boolean): void }) | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  const ask = useCallback<Ask>(
    (o) =>
      new Promise<boolean>((resolve) => {
        returnFocus.current = document.activeElement as HTMLElement | null;
        setReq((prev) => {
          prev?.resolve(false); // a second question replaces the first, which counts as "no"
          return { ...o, resolve };
        });
      }),
    [],
  );

  const close = useCallback(
    (ok: boolean) => {
      req?.resolve(ok);
      setReq(null);
      returnFocus.current?.focus?.();
    },
    [req],
  );

  useEffect(() => {
    if (!req) return;
    box.current
      ?.querySelector<HTMLButtonElement>(req.danger ? '[data-answer="no"]' : '[data-answer="yes"]')
      ?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        close(false);
      } else if (e.key === 'Tab') {
        const buttons = [...(box.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();
        buttons[(i + (e.shiftKey ? buttons.length - 1 : 1)) % buttons.length]?.focus();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [req, close]);

  return (
    <Ctx.Provider value={ask}>
      {children}
      {req && (
        <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close(false)}>
          <div
            ref={box}
            className="confirm-box"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-title"
            aria-describedby={req.message ? 'confirm-message' : undefined}
          >
            <h2 id="confirm-title">{req.title}</h2>
            {req.message && <p id="confirm-message">{req.message}</p>}
            <div className="row confirm-actions">
              <button type="button" className="btn" data-answer="no" onClick={() => close(false)}>
                {req.cancelLabel ?? t('confirm.goBack')}
              </button>
              <button
                type="button"
                className={req.danger ? 'btn danger' : 'btn primary'}
                data-answer="yes"
                onClick={() => close(true)}
              >
                {req.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </Ctx.Provider>
  );
}

export function useConfirm(): Ask {
  const ask = useContext(Ctx);
  if (!ask) throw new Error('useConfirm outside ConfirmProvider');
  return ask;
}

/** The same question on every document draft (sales, purchases, returns, adjustments). */
export const DISCARD_DRAFT = (): ConfirmOptions => ({
  title: t('confirm.discardThisDraft'),
  message: t('confirm.itWillBeKeptAs'),
  confirmLabel: t('common.discardDraft'),
  cancelLabel: t('confirm.keepDraft'),
  danger: true,
});
