// Platform admin console, step 1 (D-153), in a real browser against the production build:
//   - `pnpm admin:create` prints a one-time link; the person sets a password + authenticator and sees 10 recovery codes
//   - sign-in = password, then a 6-digit code; a wrong password and a wrong code are refused with a plain message
//   - the session survives a reload (refresh cookie) and ends on sign-out
//   - support sees no Staff menu and the server refuses the staff list
//   - a business session is not a console session
//   - 15 minutes without activity signs out
// Authenticator codes come from the secret shown on the setup page (RFC 6238, same code as the server checks).
import { execSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN_ENV, WEB_PORT } from './global-setup';
import { signIn, state, tenant, url } from './support/helpers';
import { ageAdminSessions, closeSql } from './support/sql';
import { base32Decode, totpAt } from '../packages/api/src/platform/admin/totp';

test.describe.configure({ mode: 'serial' });
test.afterAll(closeSql);

const PW = 'Console-Password-123';
const OWNER = 'e2e-owner@ezitrd.test';
const SUPPORT = 'e2e-support@ezitrd.test';

/** The same command the owner runs; the e2e database and secrets are passed through the environment. */
function adminCreate(email: string, role: 'owner' | 'support'): string {
  const out = execSync(`pnpm admin:create --email ${email} --name "E2E ${role}" --role ${role}`, {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ...ADMIN_ENV,
      PG_DATABASE: state().database,
      PUBLIC_WEB_URL: `http://localhost:${WEB_PORT}`,
    },
    encoding: 'utf8',
  });
  const m = /http\S+\/admin\/setup\?token=\S+/.exec(out);
  if (!m) throw new Error(`no setup link in: ${out}`);
  return m[0];
}

/** Open the setup link, finish it, return what the person must keep: the authenticator key and 10 recovery codes. */
async function setUp(page: Page, link: string) {
  await page.goto(link);
  const secretText = await page.getByTestId('setup-secret').innerText();
  const key = base32Decode(secretText.replace(/\s/g, ''));
  await page.getByLabel(/Choose a password/).fill(PW);
  await page.getByLabel(/The 6-digit code/).fill(totpAt(key, Date.now() / 1000));
  await page.getByRole('button', { name: 'Finish setup' }).click();
  await expect(page.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible();
  const recovery = (await page.getByTestId('recovery-codes').innerText()).split(/\s+/).filter(Boolean);
  expect(recovery).toHaveLength(10);
  return { key, recovery };
}

async function passwordStep(page: Page, email: string, password: string) {
  await page.goto(url('/admin/login'));
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Continue' }).click();
}

let owner: { key: Buffer; recovery: string[] };
let support: { key: Buffer; recovery: string[] };

test('setup link: password, authenticator, recovery codes; the link works once', async ({ page }) => {
  const link = adminCreate(OWNER, 'owner');
  owner = await setUp(page, link);
  await page.screenshot({ path: 'test-results/admin/setup-recovery-codes.png' });
  await page.goto(link);
  await expect(page.locator('.error[role="alert"]')).toContainText('not valid or has expired');
});

test('owner: wrong password, wrong code, then in; reload keeps the session; sign-out ends it', async ({
  page,
}) => {
  await passwordStep(page, OWNER, 'not the password at all');
  await expect(page.locator('.error[role="alert"]')).toHaveText('Email or password is incorrect.');

  await passwordStep(page, OWNER, PW);
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await page.getByLabel(/6-digit code/).fill('000000');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.error[role="alert"]')).toHaveText('The code is not correct.');

  // The setup used this half-minute's code, so use the next step's (the server accepts one step ahead).
  await page.getByLabel(/6-digit code/).fill(totpAt(owner.key, Date.now() / 1000 + 30));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(page.getByText('E2E owner').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/admin/overview.png' });

  await page.getByRole('link', { name: 'Staff' }).click();
  await expect(page.getByRole('heading', { name: 'Staff' })).toBeVisible();
  await expect(page.getByRole('cell', { name: OWNER })).toBeVisible();

  await page.reload(); // the refresh cookie restores the session; no new sign-in
  await expect(page.getByRole('heading', { name: 'Staff' })).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/admin\/login/);
  await page.goto(url('/admin'));
  await expect(page).toHaveURL(/\/admin\/login/);
});

test('support: signs in with a recovery code, has no Staff menu, the server refuses the staff list; idle sign-out', async ({
  page,
}) => {
  support = await setUp(page, adminCreate(SUPPORT, 'support'));
  await passwordStep(page, SUPPORT, PW);
  await page.getByLabel(/6-digit code/).fill(support.recovery[0]!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Staff' })).toHaveCount(0);

  await page.goto(url('/admin/staff')); // typed by hand: hidden menu is cosmetic, the server decides
  await expect(page.locator('.error[role="alert"]')).toContainText('do not have permission');

  // 15 minutes without activity (the server's clock moved back): the next page load is signed out.
  await ageAdminSessions(SUPPORT, 16);
  await page.goto(url('/admin'));
  await expect(page).toHaveURL(/\/admin\/login/);

  // The used recovery code does not work again.
  await passwordStep(page, SUPPORT, PW);
  await page.getByLabel(/6-digit code/).fill(support.recovery[0]!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.error[role="alert"]')).toHaveText('The code is not correct.');
});

test('read screens: overview, businesses, one business, signups, system, audit; support sees no money', async ({
  page,
}) => {
  const alpha = tenant(0);
  // The owner signs in with a recovery code (authenticator codes of this half-minute were used above).
  await passwordStep(page, OWNER, PW);
  await page.getByLabel(/6-digit code/).fill(owner.recovery[0]!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(page.getByText('Monthly recurring income')).toBeVisible();
  await expect(page.getByText('Collected this month')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Needs attention' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Signup funnel, last 30 days' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Income per month/ })).toBeVisible();
  await page.getByRole('button', { name: 'Show as table' }).click();
  await expect(page.getByRole('columnheader', { name: 'Collected' })).toBeVisible();
  await page.screenshot({ path: 'test-results/admin/overview-read.png', fullPage: true });

  await page.getByRole('link', { name: 'Businesses' }).click();
  await expect(page.getByRole('heading', { name: 'Businesses' })).toBeVisible();
  await expect(page.getByRole('link', { name: alpha.name })).toBeVisible();
  await page.getByLabel('Search').fill('zzz-nothing-like-this');
  await expect(page.getByText('No business matches.')).toBeVisible();
  await page.getByLabel('Search').fill(alpha.name);
  await page.screenshot({ path: 'test-results/admin/businesses.png' });
  await page.getByRole('link', { name: alpha.name }).click();
  await expect(page.getByRole('heading', { name: alpha.name })).toBeVisible();
  await expect(page.getByText('Documents posted this month')).toBeVisible();
  await page.getByRole('tab', { name: 'Users' }).click();
  await expect(page.getByRole('cell', { name: alpha.email, exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Subscription & payments' }).click();
  await expect(page.getByRole('heading', { name: 'Payments' })).toBeVisible();
  await page.getByRole('tab', { name: 'History' }).click();
  await page.screenshot({ path: 'test-results/admin/business-page.png' });

  await page.getByRole('link', { name: 'Signups' }).click();
  await expect(page.getByRole('heading', { name: 'Signups' })).toBeVisible();
  await page.getByRole('tab', { name: /Not confirmed/ }).click();
  await page.getByRole('tab', { name: 'Blocked' }).click();
  await page.getByRole('link', { name: 'System' }).click();
  await expect(page.getByRole('heading', { name: 'Checks' })).toBeVisible();
  await expect(page.getByText(/Database size/i).first()).toBeVisible();
  await page.getByRole('link', { name: 'Audit log' }).click();
  await expect(page.getByRole('cell', { name: 'login_password_ok' }).first()).toBeVisible();
  await page.screenshot({ path: 'test-results/admin/audit.png' });
  await page.getByRole('button', { name: 'Sign out' }).click();

  // Support: no money on screen, no audit log menu, and the server refuses the audit log
  await passwordStep(page, SUPPORT, PW);
  await page.getByLabel(/6-digit code/).fill(support.recovery[1]!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(page.getByText('Monthly recurring income')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: /Income per month/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Audit log' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Businesses' }).click();
  await expect(page.getByRole('link', { name: alpha.name })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Monthly value' })).toHaveCount(0);
  await page.getByRole('link', { name: alpha.name }).click();
  await expect(page.getByRole('tab', { name: 'Subscription & payments' })).toHaveCount(0);
  await page.goto(url('/admin/audit'));
  await expect(page.locator('.error[role="alert"]')).toContainText('do not have permission');
});

test('a business sign-in is not a console sign-in', async ({ page }) => {
  await signIn(page, 0);
  await expect(page).toHaveURL(/\/dashboard/);
  await page.goto(url('/admin'));
  await expect(page).toHaveURL(/\/admin\/login/);
  await expect(page.getByRole('heading', { name: 'Staff sign-in' })).toBeVisible();
});
