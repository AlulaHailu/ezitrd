// D-149 step 2 / D-151: screen text comes from t('key') (apps/web/src/lib/i18n.tsx), never written straight into
// a .tsx file, so every text can be shown in Amharic too. This rule refuses:
//   1. JSX text with letters:                 <p>Save</p>
//   2. a text attribute with letters:          <Field label="Name"> placeholder="…" title="…" aria-label="…"
//   3. a quoted text shown as a JSX child:     <p>{busy ? 'Saving…' : 'Save'}</p>
//   4. a quoted text given to a message call:  setError('Something went wrong'), run(fn, 'Saved.')
// Allowed: text inside <code> or <kbd> (CSV column names, field names), and the words in ALLOWED (brand names,
// fixed abbreviations). Add a key to packages/shared/src/i18n/en.ts and use t('key') instead.
// What the rule cannot see: other text in code (for example a label list). Review new screens for that.

const LETTERS = /[A-Za-z]{2,}/;
const TEXT_ATTRS = new Set([
  'title',
  'label',
  'placeholder',
  'aria-label',
  'alt',
  'newLabel',
  'searchHint',
  'backLabel',
  'emptyLabel',
  'explain',
  'note',
  'done',
  'cancelLabel',
  'confirmLabel',
  'message',
  'hint',
  'heading',
]);
const MESSAGE_CALLS = new Set(['setError', 'setNotice', 'setMessage', 'run', 'finish']);
const ALLOWED = new Set(['EziTrd', 'EN']);
const CODE_TAGS = new Set(['code', 'kbd']);

function hasText(s) {
  return typeof s === 'string' && LETTERS.test(s) && !ALLOWED.has(s.trim());
}

function literalText(node) {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral') return node.quasis.map((q) => q.value.cooked).join(' ');
  return null;
}

/** Quoted texts that end up on the screen through ?:, &&, || and ??. */
function shownLiterals(node, out = []) {
  if (!node) return out;
  if (node.type === 'ConditionalExpression') {
    shownLiterals(node.consequent, out);
    shownLiterals(node.alternate, out);
  } else if (node.type === 'LogicalExpression') {
    if (node.operator !== '&&') shownLiterals(node.left, out);
    shownLiterals(node.right, out);
  } else if (hasText(literalText(node))) out.push(node);
  return out;
}

function insideCode(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (
      p.type === 'JSXElement' &&
      p.openingElement.name.type === 'JSXIdentifier' &&
      CODE_TAGS.has(p.openingElement.name.name)
    )
      return true;
  }
  return false;
}

const MSG = "Screen text must come from t('key') (packages/shared/src/i18n/en.ts), D-149.";

export default {
  meta: { type: 'problem', schema: [], docs: { description: 'No plain English text in screens (D-149).' } },
  create(context) {
    const report = (node) => context.report({ node, message: MSG });
    return {
      JSXText(node) {
        if (hasText(node.value) && !insideCode(node)) report(node);
      },
      JSXAttribute(node) {
        if (node.name.type !== 'JSXIdentifier' || !TEXT_ATTRS.has(node.name.name) || !node.value) return;
        if (node.value.type === 'Literal' && hasText(node.value.value)) report(node.value);
        if (node.value.type === 'JSXExpressionContainer')
          shownLiterals(node.value.expression).forEach(report);
      },
      JSXExpressionContainer(node) {
        if (node.parent.type === 'JSXAttribute' || insideCode(node)) return;
        shownLiterals(node.expression).forEach(report);
      },
      CallExpression(node) {
        const c = node.callee;
        const name =
          c.type === 'Identifier'
            ? c.name
            : c.type === 'MemberExpression' && c.property.type === 'Identifier'
              ? c.property.name
              : '';
        if (!MESSAGE_CALLS.has(name)) return;
        // Only sentence-like texts: finish(doc, 'notice', …) passes a kind, not a text.
        for (const a of node.arguments)
          shownLiterals(a)
            .filter((n) => /^[A-Z]|\s/.test(literalText(n).trim()))
            .forEach(report);
      },
    };
  },
};
