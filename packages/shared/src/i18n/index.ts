// D-149: screen and message text in English or Amharic. One small helper instead of a translation library, so
// the owner can read it later (docs/plans/amharic.md §3).
//   en.ts  every text, by key. English is the master list.
//   am.ts  the same keys in Amharic. Its type is Dictionary, so TypeScript refuses a missing or an extra key.
// A text is either a string with {named} values, or a small function where English needs a plural.
// What people type (item names, customers) is never translated.
import { z } from 'zod';
import { am } from './am';
import { en } from './en';

export const LANGUAGES = ['en', 'am'] as const;
export type Language = (typeof LANGUAGES)[number];
export const languageSchema = z.enum(LANGUAGES);
export const updateLanguageBody = z.object({ language: languageSchema }).strict();

/** Values for {named} places. Like React, null / undefined / false show as nothing (`{cond && x}`). */
export type Params = Record<string, string | number | null | undefined | false>;
export type Entry = string | ((p: Params) => string);
export type MessageKey = keyof typeof en;
export type Dictionary = { readonly [K in MessageKey]: Entry };

const DICTIONARIES: Record<Language, Dictionary> = { en, am };

export function isLanguage(v: unknown): v is Language {
  return v === 'en' || v === 'am';
}

/** 'Available: {n}' + { n: 12 } -> 'Available: 12'. A name that was not given at all stays visible as {n}. */
export function fillParams(text: string, params: Params): string {
  return text.replace(/\{(\w+)\}/g, (all, name: string) => {
    if (!(name in params)) return all;
    const v = params[name];
    return v === null || v === undefined || v === false ? '' : String(v);
  });
}

/** The text for `key` in `lang`. An unknown language (old cookie, bad value) gives English. */
export function t(lang: Language, key: MessageKey, params: Params = {}): string {
  const entry = (DICTIONARIES[lang] ?? en)[key];
  return typeof entry === 'function' ? entry(params) : fillParams(entry, params);
}

/** Before sign-in: the language cookie if valid, else the browser's Accept-Language (first en/am wins), else English. */
export function languageFrom(
  cookie: string | null | undefined,
  acceptLanguage: string | null | undefined,
): Language {
  if (isLanguage(cookie)) return cookie;
  for (const part of (acceptLanguage ?? '').split(',')) {
    const code = part.trim().split(';')[0]!.split('-')[0]!.toLowerCase();
    if (isLanguage(code)) return code;
  }
  return 'en';
}

/** Name of the cookie that keeps the choice made on the sign-in pages (not secret, readable by the page). */
export const LANGUAGE_COOKIE = 'ezitrd_lang';
