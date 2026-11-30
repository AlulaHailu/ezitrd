// D-149: Amharic texts. Same keys as en.ts (TypeScript checks). Plain everyday Amharic of the Addis trade,
// polite form (እርስዎ). DRAFT by Claude: a native speaker must review before customers see it (Q22).
import type { Dictionary, Params } from './index';

export const am: Dictionary = {
  'lang.name': 'አማርኛ',
  'lang.label': 'ቋንቋ',
  'lang.changeFailed': 'ቋንቋውን መቀየር አልተቻለም። እንደገና ይሞክሩ።',
  'money.currency': 'ብር',
  'common.items': (p: Params) => (String(p.n) === '1' ? '1 ዕቃ' : `${p.n} ዕቃዎች`),
};
