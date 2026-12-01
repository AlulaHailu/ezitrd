// D-149 / D-151: the rule that keeps plain English text out of the screens.
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import rule from './no-screen-text.js';

const linter = new Linter({ configType: 'flat' });
function problems(code: string): number {
  return linter.verify(
    code,
    {
      files: ['**/*.jsx'],
      languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
      plugins: { ezitrd: { rules: { 'no-screen-text': rule } } },
      rules: { 'ezitrd/no-screen-text': 'error' },
    },
    'x.jsx',
  ).length;
}

describe('no-screen-text', () => {
  it('refuses English text written straight into a screen', () => {
    expect(problems('<p>Save</p>')).toBe(1);
    expect(problems('<Field label="Name" />')).toBe(1);
    expect(problems('<input placeholder="Search by name" />')).toBe(1);
    expect(problems('<p>{busy ? "Saving…" : "Save"}</p>')).toBe(2);
    expect(problems('<p>{`Line ${n}`}</p>')).toBe(1);
    expect(problems('setError("Something went wrong.")')).toBe(1);
    expect(problems('run(fn, "Saved.")')).toBe(1);
  });

  it('accepts t() and text that is not screen text', () => {
    expect(problems('<p>{t("common.save")}</p>')).toBe(0);
    expect(problems('<Field label={t("common.name")} />')).toBe(0);
    expect(problems('<p className="muted small">{fmtMoney(x)} · {n}</p>')).toBe(0);
    expect(problems('<code>attr:Brand</code>')).toBe(0); // CSV column names stay English
    expect(problems('<span>EziTrd</span>')).toBe(0);
    expect(problems('finish(doc, "notice", t("x"))')).toBe(0); // a kind, not a text
    expect(problems('<input type="checkbox" name="active" />')).toBe(0);
  });
});
