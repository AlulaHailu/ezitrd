// D-149: the translation helper. English is the master list; am.ts must have exactly the same keys
// (TypeScript refuses a missing or extra key, see the Dictionary type), these tests pin the behaviour of t().
import { describe, expect, it } from 'vitest';
import { formatEthiopian, ETHIOPIAN_MONTHS_AM } from '../src/ethiopic';
import { am } from '../src/i18n/am';
import { en } from '../src/i18n/en';
import { fillParams, isLanguage, languageFrom, t, type MessageKey } from '../src/i18n';

describe('t()', () => {
  it('gives the text in the asked language', () => {
    expect(t('en', 'lang.name')).toBe('English');
    expect(t('am', 'lang.name')).toBe('አማርኛ');
  });

  it('fills {named} values', () => {
    expect(fillParams('Available: {n} {unit}', { n: '12', unit: 'pcs' })).toBe('Available: 12 pcs');
    expect(fillParams('{a} and {a}', { a: 'x' })).toBe('x and x');
  });

  it('leaves a value that was not given visible, so a mistake shows on screen instead of vanishing', () => {
    expect(fillParams('Hello {name}', {})).toBe('Hello {name}');
    // Like React: an empty value shows as nothing (`{cond && x}`).
    expect(fillParams('a{x}b{y}c{z}', { x: null, y: undefined, z: false })).toBe('abc');
    expect(fillParams('{n}', { n: 0 })).toBe('0');
  });

  it('uses the function form for plurals', () => {
    expect(t('en', 'common.items', { n: 1 })).toBe('1 item');
    expect(t('en', 'common.items', { n: 3 })).toBe('3 items');
    expect(t('am', 'common.items', { n: 3 })).toBe('3 ዕቃዎች');
  });

  it('falls back to English for an unknown language value from outside (cookie, old row)', () => {
    expect(t('xx' as 'en', 'lang.name')).toBe('English');
  });

  it('am.ts has exactly the keys of en.ts (also enforced by the type)', () => {
    expect(Object.keys(am).sort()).toEqual(Object.keys(en).sort());
  });

  it('every Amharic text is written in Ethiopic letters or is a deliberate exception', () => {
    // Texts that are the same in both languages on purpose (codes and field names traders use as they are).
    const sameOnPurpose = new Set<MessageKey>([
      'customers.list.tin',
      'vendors.list.tin',
      'items.doc.sku',
      'items.list.sku',
      'stores.list.pcs',
      'import.list.electronicsGtMobileGtScreen', // an example category path, as typed in the CSV file
    ]);
    for (const key of Object.keys(en) as MessageKey[]) {
      const value = am[key];
      if (typeof value !== 'string' || sameOnPurpose.has(key)) continue;
      expect(/[ሀ-᎟]/.test(value), `${key}: "${value}" has no Amharic letters`).toBe(true);
    }
  });

  it('every Amharic text keeps the {named} values of the English one, so no figure goes missing', () => {
    const names = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of Object.keys(en) as MessageKey[]) {
      const e = en[key];
      const a = am[key];
      if (typeof e !== 'string' || typeof a !== 'string') continue;
      expect(names(a), key).toEqual(names(e));
    }
  });

  it('plural texts in Amharic show the number they are given', () => {
    for (const key of Object.keys(en) as MessageKey[]) {
      const a = am[key];
      if (typeof a !== 'function') continue;
      const text = a({ n: 7, count: 7, overdue: '1,000.00' });
      expect(text, key).toMatch(/7/);
      expect(/[ሀ-᎟]/.test(text), key).toBe(true);
    }
  });
});

describe('language values from outside', () => {
  it('accepts only en and am', () => {
    expect(isLanguage('am')).toBe(true);
    expect(isLanguage('en')).toBe(true);
    expect(isLanguage('fr')).toBe(false);
    expect(isLanguage(undefined)).toBe(false);
  });

  it('reads a cookie value, then Accept-Language, else English', () => {
    expect(languageFrom('am', 'en-US,en;q=0.9')).toBe('am');
    expect(languageFrom(undefined, 'am-ET,am;q=0.9,en;q=0.8')).toBe('am');
    expect(languageFrom(undefined, 'en-GB,am;q=0.5')).toBe('en');
    expect(languageFrom('garbage', 'fr-FR')).toBe('en');
    expect(languageFrom(null, null)).toBe('en');
  });
});

describe('Ethiopian dates in Amharic', () => {
  it('names the 13 months in Ethiopic letters', () => {
    expect(ETHIOPIAN_MONTHS_AM).toHaveLength(13);
    expect(ETHIOPIAN_MONTHS_AM[0]).toBe('መስከረም');
    expect(ETHIOPIAN_MONTHS_AM[12]).toBe('ጳጉሜ');
  });

  it('formats a date with the Amharic month name and ordinary digits', () => {
    expect(formatEthiopian('2024-09-11', 'am')).toBe('መስከረም 1, 2017');
    expect(formatEthiopian('2023-09-11', 'am')).toBe('ጳጉሜ 6, 2015');
    expect(formatEthiopian('2024-09-11')).toBe('Meskerem 1, 2017'); // English stays the default
  });
});
