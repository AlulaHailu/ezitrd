'use client';
// A small in-app form dialog for the console's actions (D-153 step 4). No browser pop-ups (D-144): a reason, a typed
// business name or an amount is asked here, the server's answer (or refusal) is shown inside the dialog.
import { useState, type ReactNode } from 'react';
import { adminApi, AdminApiError } from '@/lib/admin-api';

export interface Field {
  name: string;
  label: string;
  type?: 'text' | 'number' | 'date' | 'textarea' | 'select';
  options?: { value: string; label: string }[];
  value?: string;
  required?: boolean;
  hint?: string;
}

export function FormDialog({
  title,
  intro,
  fields,
  submitLabel,
  danger,
  onClose,
  onDone,
  action,
}: {
  title: string;
  intro?: ReactNode;
  fields: Field[];
  submitLabel: string;
  danger?: boolean;
  onClose: () => void;
  onDone: (reply: Record<string, unknown>) => void;
  /** POST path and how to turn the typed values into a body. */
  action: { path: string; body?: (v: Record<string, string>) => unknown };
}): ReactNode {
  const [v, setV] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      fields.map((f) => [f.name, f.value ?? (f.type === 'select' ? (f.options?.[0]?.value ?? '') : '')]),
    ),
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    const missing = fields.find((f) => f.required && !v[f.name]?.trim());
    if (missing) return setError(`${missing.label} is required.`);
    setBusy(true);
    setError('');
    try {
      const reply = await adminApi<Record<string, unknown>>(action.path, {
        method: 'POST',
        body: action.body ? action.body(v) : v,
      });
      onDone(reply ?? {});
    } catch (e) {
      setError(e instanceof AdminApiError ? e.message : 'Something went wrong.');
      setBusy(false);
    }
  }

  return (
    <div className="adm-modal-back" role="presentation">
      <form
        className="adm-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        noValidate
      >
        <h2>{title}</h2>
        {intro && <p className="muted">{intro}</p>}
        {fields.map((f) => (
          <label key={f.name} className="adm-field">
            <span>
              {f.label}
              {f.required && <b aria-hidden> *</b>}
            </span>
            {f.type === 'textarea' ? (
              <textarea
                rows={3}
                value={v[f.name]}
                onChange={(e) => setV({ ...v, [f.name]: e.target.value })}
              />
            ) : f.type === 'select' ? (
              <select value={v[f.name]} onChange={(e) => setV({ ...v, [f.name]: e.target.value })}>
                {f.options?.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type={f.type ?? 'text'}
                inputMode={f.type === 'number' ? 'decimal' : undefined}
                value={v[f.name]}
                onChange={(e) => setV({ ...v, [f.name]: e.target.value })}
                autoComplete="off"
              />
            )}
            {f.hint && <small className="muted">{f.hint}</small>}
          </label>
        ))}
        {error && (
          <p className="adm-err" role="alert">
            {error}
          </p>
        )}
        <div className="adm-modal-actions">
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className={danger ? 'danger' : 'primary'} disabled={busy}>
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
