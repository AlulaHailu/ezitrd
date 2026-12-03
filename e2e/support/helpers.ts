// Shared helpers for the browser tests.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { WEB_PORT, type E2eState } from '../global-setup';
import { t as text, type Language } from '../../packages/shared/src/i18n';

export function state(): E2eState {
  return JSON.parse(readFileSync(join(import.meta.dirname, '..', '.state.json'), 'utf8')) as E2eState;
}

/** Tenant 0 = e2e-alpha (Alpha Trading PLC), tenant 1 = e2e-beta (Beta Wholesale PLC). Both Admins share one email. */
export function tenant(i: 0 | 1) {
  return state().tenants[i]!;
}

/** D-152: one address for every business; the signed-in session decides which business a page shows. */
export const url = (path: string) => `http://localhost:${WEB_PORT}${path}`;

export async function signIn(page: Page, i: 0 | 1 = 0) {
  const t = tenant(i);
  await signInAs(page, t.email, t.password, 'en', t.name);
}

/**
 * Sign in on /login. `lang`: the language the sign-in page shows (the ezitrd_lang cookie of this browser
 * context). `workspace`: the business to pick when this email + password open several (D-152).
 */
export async function signInAs(
  page: Page,
  email: string,
  password: string,
  lang: Language = 'en',
  workspace?: string,
) {
  await page.goto(url('/login'));
  // Typing before React has taken over the page can be lost; wait until the page has settled.
  await page.waitForLoadState('networkidle');
  await page.getByLabel(text(lang, 'common.email')).fill(email);
  await page.getByLabel(text(lang, 'login.list.password')).fill(password);
  const signInButton = page.getByRole('button', { name: text(lang, 'login.list.signIn'), exact: true });
  const limited = page.getByText('Too many attempts. Wait a moment and try again.');
  // Signed in = Sign out in the header (computer) or ☰ (phone, D-155: Sign out is inside the closed menu).
  const signedIn = page
    .getByRole('button', { name: text(lang, 'layout.signOut') })
    .or(page.getByRole('button', { name: text(lang, 'layout.openMenu') }));
  const choose = page.getByRole('heading', { name: text(lang, 'login.list.chooseWorkspace') });
  // The whole suite signs in more than 10 times a minute, the real login limit (per IP). Wait it out once
  // instead of weakening the limit for tests, then press the same button again.
  const waitOutLimit = async (retry: () => Promise<void>) => {
    if (!(await limited.isVisible())) return;
    test.info().setTimeout(test.info().timeout + 75_000);
    await page.waitForTimeout(61_000);
    await retry();
  };

  await signInButton.click();
  await expect(signedIn.or(limited).or(choose)).toBeVisible();
  await waitOutLimit(async () => {
    await signInButton.click();
    await expect(signedIn.or(choose)).toBeVisible();
  });
  if (await choose.isVisible()) {
    if (!workspace) throw new Error(`${email} opens several businesses: say which one`);
    const pick = page.getByRole('button', { name: workspace, exact: true });
    await pick.click();
    await expect(signedIn.or(limited)).toBeVisible();
    await waitOutLimit(() => pick.click());
  }
  await expect(signedIn).toBeVisible();
}

/**
 * Say yes to the app's own confirmation box (D-144) whenever it appears on this page (tax switch, import,
 * delete, discard, cancel). Playwright clicks it before the next action or check while it is open.
 */
export async function acceptDialogs(page: Page) {
  await page.addLocatorHandler(page.locator('.confirm-box'), async (box) => {
    await box.locator('[data-answer="yes"]').click();
  });
}

/**
 * The link in the latest email to `to` whose link contains `path`. The e2e server uses the console mail
 * transport, so emails are in e2e/.logs/app.log. Emails are sent after the transaction commits: poll briefly.
 */
export async function emailLink(to: string, path: string): Promise<string> {
  const log = join(import.meta.dirname, '..', '.logs', 'app.log');
  const until = Date.now() + 10_000;
  while (Date.now() < until) {
    const text = existsSync(log) ? readFileSync(log, 'utf8') : '';
    const blocks = text.split('--- email (console transport) ---').filter((b) => b.includes(`To: ${to}`));
    for (const b of blocks.reverse()) {
      const m = /(https?:\/\/\S+)/.exec(b);
      if (m && m[1]!.includes(path)) return m[1]!;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`no email to ${to} with a ${path} link in e2e/.logs/app.log`);
}
