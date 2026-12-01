// D-149: which languages the screens offer, and which one a user sees (docs/plans/amharic.md §3).
import type { Language } from '@ezitrd/shared';
import type { Config } from '../config';

/** Amharic is offered while AMHARIC_UI is on (default since 2026-12-01: the owner reviews the texts, Q22). */
export function offeredLanguages(config: Config): Language[] {
  return config.amharicUi ? ['en', 'am'] : ['en'];
}

/** The user's stored choice if it is offered, else English. The stored choice is kept either way, so the
 *  screens switch by themselves once Amharic is turned on. */
export function screenLanguage(stored: string, config: Config): Language {
  return stored === 'am' && config.amharicUi ? 'am' : 'en';
}
