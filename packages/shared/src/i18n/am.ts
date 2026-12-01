// D-149: Amharic texts. Same keys as en.ts (TypeScript checks). Plain everyday Amharic of the Addis trade,
// polite form (እርስዎ). DRAFT by Claude: a native speaker must review before customers see it (Q22).
import { en } from './en';
import type { Dictionary, Params } from './index';

/** The Amharic texts written so far. TypeScript refuses a key that en.ts does not have. */
export const amWritten = {
  'lang.name': 'አማርኛ',
  'lang.label': 'ቋንቋ',
  'lang.changeFailed': 'ቋንቋውን መቀየር አልተቻለም። እንደገና ይሞክሩ።',
  'money.currency': 'ብር',
  'common.items': (p: Params) => (String(p.n) === '1' ? '1 ዕቃ' : `${p.n} ዕቃዎች`),
} satisfies Partial<Dictionary>;

// TEMPORARY (D-151): until the Amharic draft (plan step 4) every text not in amWritten shows in English. Step 4
// writes them all and changes this to `export const am: Dictionary = { ... }` again, so TypeScript then lists
// every key that has no Amharic text.
export const am: Dictionary = { ...en, ...amWritten };
