// D-149: English texts, the master list. Add every new screen text here first, then the same key in am.ts.
// Keys: '<area>.<what>', lower case. Values: {named} placeholders, or a function for plurals.
import type { Params } from './index';

export const en = {
  'lang.name': 'English',
  'lang.label': 'Language',
  'lang.changeFailed': 'Could not change the language. Try again.',
  'money.currency': 'ETB',
  'common.items': (p: Params) => (String(p.n) === '1' ? '1 item' : `${p.n} items`),
} as const;
