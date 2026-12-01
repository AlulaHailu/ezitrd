'use client';
// Shared by /reset-password and /accept-invite: the token comes from the emailed link.
import { useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '@/lib/api';
import { t } from '@/lib/i18n';

export function SetPasswordForm({
  endpoint,
  title,
  done,
}: {
  endpoint: string;
  title: string;
  done: string;
}) {
  const token = useSearchParams().get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (password !== confirm) {
      setError(t('setPasswordForm.theTwoPasswordsDoNot'));
      return;
    }
    setBusy(true);
    try {
      await api(endpoint, { method: 'POST', body: { token, password } });
      setOk(true);
    } catch (err) {
      const details =
        err instanceof ApiError ? (err.details as { fieldErrors?: { password?: string[] } }) : undefined;
      setError(
        details?.fieldErrors?.password?.[0] ??
          (err instanceof ApiError ? err.message : t('common.somethingWentWrong')),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <h1 style={{ fontSize: 28 }}>{title}</h1>
      {ok ? (
        <>
          <div className="notice" role="status">
            {done}
          </div>
          <a className="btn primary" href="/login">
            {t('setPasswordForm.signIn')}
          </a>
        </>
      ) : !token ? (
        <div className="error">{t('setPasswordForm.thisLinkIsIncompleteOpen')}</div>
      ) : (
        <>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          <div>
            <label className="lbl" htmlFor="pw">
              {t('setPasswordForm.newPasswordAtLeast10')}
            </label>
            <input
              id="pw"
              className="in"
              type="password"
              autoComplete="new-password"
              required
              minLength={10}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <div>
            <label className="lbl" htmlFor="pw2">
              {t('setPasswordForm.repeatNewPassword')}
            </label>
            <input
              id="pw2"
              className="in"
              type="password"
              autoComplete="new-password"
              required
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
          <button className="btn primary" disabled={busy}>
            {t('setPasswordForm.savePassword')}
          </button>
        </>
      )}
    </form>
  );
}
