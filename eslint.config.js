// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/.next/**', '**/.next-e2e/**', 'playwright-report/**', 'test-results/**', 'e2e/.logs/**', 'docs/**', 'db/**', '**/next-env.d.ts'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      // Money and quantities must never be JS floats. Use decimal.js (see CLAUDE.md).
      'no-restricted-globals': [
        'error',
        { name: 'parseFloat', message: 'Use decimal.js for money/quantity.' },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'Number', property: 'parseFloat', message: 'Use decimal.js for money/quantity.' },
      ],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    // D-144: no browser pop-ups in the web app. Use useConfirm() (lib/confirm.tsx) or an in-app message.
    files: ['apps/web/**/*.{ts,tsx}'],
    rules: { 'no-alert': 'error' },
  },
);
