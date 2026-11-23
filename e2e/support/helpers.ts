// Shared helpers for the browser tests.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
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
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

/** Accept every window.confirm() on this page (tax switch, import, delete). */
export function acceptDialogs(page: Page) {
  page.on('dialog', (d) => void d.accept());
}
