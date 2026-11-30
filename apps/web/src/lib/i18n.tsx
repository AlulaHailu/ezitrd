'use client';
// D-149: the language of the screens (docs/plans/amharic.md). Signed in: the user's own choice from the server
// (sign-in payload / refresh). Before sign-in: the cookie set by the switch on the sign-in pages, else English.
// Every screen text comes from t(key) with the dictionaries in packages/shared/src/i18n.
import {
  LANGUAGE_COOKIE,
  isLanguage,
  t as translate,
  type Language,
  type MessageKey,
  type Params,
} from '@ezitrd/shared';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, setSession } from './api';
import { useSession } from './session';

interface LanguageState {
  language: Language;
  /** Saves the choice: on the server when signed in, always in the cookie (for the sign-in pages). */
  choose(language: Language): Promise<void>;
}

const Ctx = createContext<LanguageState | null>(null);

function readCookie(): Language | null {
  const m = document.cookie.match(new RegExp(`(?:^|; )${LANGUAGE_COOKIE}=([^;]*)`));
  return m && isLanguage(m[1]) ? m[1] : null;
}

// A language picked on the sign-in page just before signing in is saved to the account after sign-in
// (otherwise the user's stored choice would switch the screens straight back). This browser tab only.
const PICKED_BEFORE_SIGN_IN = 'ezitrd_lang_picked';

function writeCookie(language: Language): void {
  // One year, whole site of this workspace address; not secret (it only picks the sign-in page language).
  document.cookie = `${LANGUAGE_COOKIE}=${language}; path=/; max-age=31536000; samesite=lax`;
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const { session } = useSession();
  // Starts as English on the server render and the first browser render (same HTML), then the cookie.
  const [cookieLang, setCookieLang] = useState<Language>('en');
  useEffect(() => setCookieLang(readCookie() ?? 'en'), []);

  const language: Language = session?.language ?? cookieLang;

  // Keep the cookie in step with the signed-in choice, so the sign-in page after signing out matches.
  useEffect(() => {
    if (session?.language) {
      writeCookie(session.language);
      setCookieLang(session.language);
    }
  }, [session?.language]);

  // Just signed in after picking a language on the sign-in page: save that pick to the account.
  const userId = session?.user.id;
  useEffect(() => {
    if (!session) return;
    const picked = sessionStorage.getItem(PICKED_BEFORE_SIGN_IN);
    if (!picked) return;
    sessionStorage.removeItem(PICKED_BEFORE_SIGN_IN);
    if (!isLanguage(picked) || picked === session.language || !session.languages.includes(picked)) return;
    api('/api/me/language', { method: 'PATCH', body: { language: picked } })
      .then(() => setSession({ ...session, language: picked }))
      .catch(() => undefined); // the switch in the header still works
    // Only when a (new) user signs in, not on every token refresh.
  }, [userId]);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  const value: LanguageState = {
    language,
    async choose(next) {
      if (session) {
        await api('/api/me/language', { method: 'PATCH', body: { language: next } });
        setSession({ ...session, language: next });
      } else {
        sessionStorage.setItem(PICKED_BEFORE_SIGN_IN, next);
      }
      writeCookie(next);
      setCookieLang(next);
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLanguage(): LanguageState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useLanguage outside LanguageProvider');
  return v;
}

/** const t = useT(); t('sales.post.button'), t('stock.available', { n: '12' }). */
export function useT(): (key: MessageKey, params?: Params) => string {
  const { language } = useLanguage();
  return (key, params) => translate(language, key, params);
}

/** Fixed labels: each language is named in its own script, whatever the current language is. */
const SWITCH_LABEL: Record<Language, string> = { en: 'EN', am: 'አማ' };

/** EN / አማ buttons. Shown only when the server offers more than one language (AMHARIC_UI). */
export function LanguageSwitch({ languages }: { languages: Language[] | undefined }) {
  const { language, choose } = useLanguage();
  const t = useT();
  const [failed, setFailed] = useState(false);
  if (!languages || languages.length < 2) return null;
  return (
    <div className="lang-switch" role="group" aria-label={t('lang.label')}>
      {languages.map((l) => (
        <button
          key={l}
          type="button"
          lang={l}
          className={l === language ? 'btn small primary' : 'btn small'}
          aria-pressed={l === language}
          onClick={() => {
            setFailed(false);
            choose(l).catch(() => setFailed(true));
          }}
        >
          {SWITCH_LABEL[l]}
        </button>
      ))}
      {failed && (
        <span className="error" role="status">
          {t('lang.changeFailed')}
        </span>
      )}
    </div>
  );
}
