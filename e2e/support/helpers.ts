// Shared helpers for the browser tests.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { WEB_PORT, type E2eState } from '../global-setup';

export function state(): E2eState {
  return JSON.parse(readFileSync(join(import.meta.dirname, '..', '.state.json'), 'utf8')) as E2eState;
}

/** Tenant 0 = e2e-alpha, tenant 1 = e2e-beta. */
export function tenant(i: 0 | 1) {
  return state().tenants[i]!;
}

export const url = (subdomain: string, path: string) => `http://${subdomain}.localhost:${WEB_PORT}${path}`;

export async function signIn(page: Page, i: 0 | 1 = 0) {
  const t = tenant(i);
  await page.goto(url(t.subdomain, '/login'));
  await page.getByLabel('Email').fill(t.email);
  await page.getByLabel('Password').fill(t.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // The whole suite signs in more than 10 times a minute, the real login limit (per IP). Wait it out once
  // instead of weakening the limit for tests.
  const limited = page.getByText('Too many attempts. Wait a moment and try again.');
  const signedIn = page.getByRole('button', { name: 'Sign out' });
  await expect(signedIn.or(limited)).toBeVisible();
  if (await limited.isVisible()) {
    test.info().setTimeout(test.info().timeout + 75_000);
    await page.waitForTimeout(61_000);
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
  await expect(signedIn).toBeVisible();
}

/** Accept every window.confirm() on this page (tax switch, import, delete). */
export function acceptDialogs(page: Page) {
  page.on('dialog', (d) => void d.accept());
}
