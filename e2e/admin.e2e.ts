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
import { emailLink, signIn, signInAs, state, tenant, url } from './support/helpers';
import { ageAdminSessions, closeSql } from './support/sql';
import {
  COMPUTER,
  PHONE,
  TABLET,
  TABLET_WIDE,
  pageWidth,
  shotName,
  tooSmall,
  wideText,
} from './support/phone';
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

/** A console menu entry. Scoped to the menu: the Overview's "Needs attention" list has buttons with the same names
 *  (e.g. "Signups" while a signup waits), so a page-wide search finds two links depending on the data. */
function menuLink(page: Page, name: string) {
  return page.getByRole('navigation', { name: 'Console menu' }).getByRole('link', { name, exact: true });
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
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await expect(page.getByText('E2E owner').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/admin/overview.png' });

  await menuLink(page, 'Staff').click();
  await expect(page.getByRole('heading', { name: 'Staff', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: OWNER })).toBeVisible();

  await page.reload(); // the refresh cookie restores the session; no new sign-in
  await expect(page.getByRole('heading', { name: 'Staff', exact: true })).toBeVisible();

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
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await expect(menuLink(page, 'Staff')).toHaveCount(0);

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
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await expect(page.getByText('Monthly recurring income')).toBeVisible();
  await expect(page.getByText('Collected this month')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Needs attention' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Signup funnel, last 30 days' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Income per month/ })).toBeVisible();
  await page.getByRole('button', { name: 'Show as table' }).click();
  await expect(page.getByRole('columnheader', { name: 'Collected' })).toBeVisible();
  await page.screenshot({ path: 'test-results/admin/overview-read.png', fullPage: true });

  await menuLink(page, 'Businesses').click();
  await expect(page.getByRole('heading', { name: 'Businesses', exact: true })).toBeVisible();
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
  await expect(page.getByRole('heading', { name: 'Payments', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'History' }).click();
  await page.screenshot({ path: 'test-results/admin/business-page.png' });

  await menuLink(page, 'Signups').click();
  await expect(page.getByRole('heading', { name: 'Signups', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: /Not confirmed/ }).click();
  await page.getByRole('tab', { name: 'Blocked' }).click();
  await menuLink(page, 'System').click();
  await expect(page.getByRole('heading', { name: 'Checks' })).toBeVisible();
  await expect(page.getByText(/Database size/i).first()).toBeVisible();
  await menuLink(page, 'Audit log').click();
  await expect(page.getByRole('cell', { name: 'login_password_ok' }).first()).toBeVisible();
  await page.screenshot({ path: 'test-results/admin/audit.png' });
  await page.getByRole('button', { name: 'Sign out' }).click();

  // Support: no money on screen, no audit log menu, and the server refuses the audit log
  await passwordStep(page, SUPPORT, PW);
  await page.getByLabel(/6-digit code/).fill(support.recovery[1]!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await expect(page.getByText('Monthly recurring income')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: /Income per month/ })).toHaveCount(0);
  await expect(menuLink(page, 'Audit log')).toHaveCount(0);
  await menuLink(page, 'Businesses').click();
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

test('actions: record payment, extend trial, notes, read-only needs the typed name, reopen; support cannot', async ({
  page,
}) => {
  const name = 'Console Action PLC';
  execSync(
    `pnpm tenant:create --company "${name}" --admin-email console-action@example.com --admin-name "Console Admin"`,
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PG_DATABASE: state().database,
        PUBLIC_WEB_URL: `http://localhost:${WEB_PORT}`,
        MAIL_TRANSPORT: 'console',
      },
      encoding: 'utf8',
    },
  );
  await passwordStep(page, OWNER, PW);
  await page.getByLabel(/6-digit code/).fill(owner.recovery[2]!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await menuLink(page, 'Businesses').click();
  await page.getByLabel('Search').fill(name);
  await page.getByRole('link', { name }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();

  // note
  await page.getByRole('tab', { name: 'Notes' }).click();
  await page.getByRole('button', { name: 'Add note' }).click();
  await page.getByLabel(/^Note/).fill('Called, pays Friday');
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(page.getByRole('cell', { name: 'Called, pays Friday' })).toBeVisible();

  // record payment -> active, payment row
  await page.getByRole('button', { name: 'Record payment', exact: true }).click();
  await page.getByLabel('Bank or mobile-money reference').fill('CBE-E2E-1');
  await page.screenshot({ path: 'test-results/admin/action-dialog.png' });
  await page.getByRole('dialog').getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByRole('status')).toContainText('Record payment: done.');
  await expect(page.getByRole('heading', { name })).toContainText('Active');
  await page.getByRole('tab', { name: 'Subscription & payments' }).click();
  await expect(page.getByRole('cell', { name: 'CBE-E2E-1' })).toBeVisible();

  // a trial cannot be extended once paying: the refusal is shown inside the dialog
  await page.getByRole('button', { name: 'Extend trial' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Extend trial' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('trial');
  await page.getByRole('button', { name: 'Cancel' }).click();

  // read-only: reason + exact name
  await page.getByRole('button', { name: /More/ }).click();
  await page.getByRole('menuitem', { name: 'Set read-only' }).click();
  await page.getByLabel(/^Reason/).fill('Asked to pause');
  await page.getByLabel(/Type the business name/).fill('wrong name');
  await page.getByRole('dialog').getByRole('button', { name: 'Set read-only' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('exactly');
  await page.getByLabel(/Type the business name/).fill(name);
  await page.getByRole('dialog').getByRole('button', { name: 'Set read-only' }).click();
  await expect(page.getByRole('heading', { name })).toContainText('Read-only');

  // reopen: a paid period covers today -> active again
  await page.getByRole('button', { name: /More/ }).click();
  await page.getByRole('menuitem', { name: 'Reopen' }).click();
  await page.getByLabel(/^Reason/).fill('Paid');
  await page.getByRole('dialog').getByRole('button', { name: 'Reopen' }).click();
  await expect(page.getByRole('heading', { name })).toContainText('Active');
  await page.screenshot({ path: 'test-results/admin/business-actions.png' });

  // the business sees it in its own history; support has no money buttons but can add notes
  await page.getByRole('button', { name: 'Sign out' }).click();
  await passwordStep(page, SUPPORT, PW);
  await page.getByLabel(/6-digit code/).fill(support.recovery[2]!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await menuLink(page, 'Businesses').click();
  await page.getByLabel('Search').fill(name);
  await page.getByRole('link', { name }).click();
  await expect(page.getByRole('button', { name: 'Record payment' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /More/ })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Notes' }).click();
  await expect(page.getByRole('cell', { name: 'Called, pays Friday' })).toBeVisible();
  await page.getByRole('tab', { name: 'Users' }).click();
  await page.getByRole('button', { name: 'Resend invite' }).click();
  await expect(page.getByRole('status')).toContainText('Invite sent.');
});

test('income, plans, settings, staff: payment listed and downloadable, price edit, holiday, invite link; support has none of it', async ({
  page,
}) => {
  await passwordStep(page, OWNER, PW);
  await page.getByLabel(/6-digit code/).fill(owner.recovery[3]!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();

  // Income: the payment recorded in the previous test, the "not VAT-registered" note, a CSV download
  await menuLink(page, 'Income').click();
  await expect(page.getByRole('heading', { name: 'Income', exact: true })).toBeVisible();
  await expect(page.getByText('not VAT-registered')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'CBE-E2E-1' })).toBeVisible();
  await page.screenshot({ path: 'test-results/admin/income.png', fullPage: true });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /Download CSV/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^ezitrd-payments-\d{4}-\d{2}\.csv$/);

  // Plans: a price edit is shown after saving
  await menuLink(page, 'Plans').click();
  await page
    .getByRole('row', { name: /Starter/ })
    .getByRole('button', { name: 'Edit' })
    .click();
  await page.getByLabel(/Monthly price/).fill('1000');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: /Starter/ })).toContainText('1,000');
  await page
    .getByRole('row', { name: /Starter/ })
    .getByRole('button', { name: 'Edit' })
    .click();
  await page.getByLabel(/Monthly price/).fill('990');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: /Starter/ })).toContainText('990');

  // Settings: VAT on without a number is refused in plain words; a holiday is added and removed
  await menuLink(page, 'Settings').click();
  await page.getByLabel('EziTrd is VAT-registered').selectOption('yes');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('.error[role=alert]')).toContainText('VAT number');
  await page.getByLabel('EziTrd is VAT-registered').selectOption('no');
  await page.getByLabel('Holiday date').fill('2027-09-11');
  await page.getByLabel('Holiday name').fill('Enkutatash');
  await page.getByRole('button', { name: 'Add holiday' }).click();
  await expect(page.getByRole('cell', { name: 'Enkutatash' })).toBeVisible();
  await page.screenshot({ path: 'test-results/admin/settings.png', fullPage: true });
  await page
    .getByRole('row', { name: /Enkutatash/ })
    .getByRole('button', { name: 'Remove' })
    .click();
  await expect(page.getByRole('cell', { name: 'Enkutatash' })).toHaveCount(0);

  // Staff: an invitation shows its one-time link
  await menuLink(page, 'Staff').click();
  await page.getByRole('button', { name: 'Add a staff member' }).click();
  await page.getByLabel(/^Name/).fill('Helper Person');
  await page.getByLabel(/^Email/).fill('helper@ezitrd.test');
  await page.getByRole('dialog').getByRole('button', { name: 'Send invitation' }).click();
  await expect(page.getByText(/\/admin\/setup\?token=/)).toBeVisible();
  await expect(page.getByRole('row', { name: /helper@ezitrd.test/ })).toContainText('not set up');
  await page.getByRole('button', { name: 'Sign out' }).click();

  // support: none of these pages in the menu, the server refuses the data
  await passwordStep(page, SUPPORT, PW);
  await page.getByLabel(/6-digit code/).fill(support.recovery[3]!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  for (const n of ['Income', 'Plans', 'Settings', 'Staff'])
    await expect(page.getByRole('link', { name: n, exact: true })).toHaveCount(0);
});

test('paid signup: owner records the payment -> business opens, user sets a password; read-only is seen by the business', async ({
  page,
  browser,
}) => {
  const tag = Math.random().toString(16).slice(2, 8);
  const business = `Paid First ${tag} PLC`;
  const email = `paid-${tag}@example.com`;

  // 1. a pay-first signup on the landing page, email confirmed: held, no workspace yet
  await page.goto(url('/#start'));
  const form = page.locator('#signupForm');
  await form.getByLabel('Business name').fill(business);
  await form.getByLabel('Your name').fill('Paid Owner');
  await form.getByLabel('Email').fill(email);
  await form.locator('#terms').check();
  await page.locator('#plan').selectOption('starter:month');
  await page.locator('#signupBtn').click();
  await expect(page.locator('#donePaid')).toBeVisible();
  await page.goto(await emailLink(email, '/signup/confirm'));
  await page.getByRole('button', { name: 'Confirm my email' }).click();
  await expect(page.getByRole('heading', { name: 'Your email is confirmed' })).toBeVisible();

  // 2. the owner records the payment in the console
  await passwordStep(page, OWNER, PW);
  await page.getByLabel(/6-digit code/).fill(owner.recovery[4]!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await menuLink(page, 'Signups').click();
  const row = page.getByRole('row').filter({ hasText: business });
  await expect(row).toContainText('starter / month');
  await row.getByRole('button', { name: 'Record payment' }).click();
  await page.getByLabel('Bank or mobile-money reference').fill('CBE-PAID-1');
  await page.getByRole('dialog').getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByRole('status')).toContainText('Done.');
  await expect(page.getByRole('row').filter({ hasText: business })).toHaveCount(0);

  // 3. the business exists, active, with the payment; its first Admin gets the invite and signs in
  await menuLink(page, 'Businesses').click();
  await page.getByLabel('Search').fill(business);
  await page.getByRole('link', { name: business }).click();
  await expect(page.getByRole('heading', { name: business })).toContainText('Active');
  await page.getByRole('tab', { name: 'Subscription & payments' }).click();
  await expect(page.getByRole('cell', { name: 'CBE-PAID-1' })).toBeVisible();

  const user = await browser.newPage();
  await user.goto(await emailLink(email, '/accept-invite'));
  await user.getByLabel('New password (at least 10 characters)').fill('paid password 1');
  await user.getByLabel('Repeat new password').fill('paid password 1');
  await user.getByRole('button', { name: 'Save password' }).click();
  await expect(user.getByRole('status')).toHaveText('Your account is ready.');
  await signInAs(user, email, 'paid password 1');
  await expect(user.getByText('This workspace is read-only')).toHaveCount(0);

  // 4. the owner sets it read-only; the business sees the banner and the server refuses a change
  await page.getByRole('button', { name: /More/ }).click();
  await page.getByRole('menuitem', { name: 'Set read-only' }).click();
  await page.getByLabel(/^Reason/).fill('E2E pause');
  await page.getByLabel(/Type the business name/).fill(business);
  await page.getByRole('dialog').getByRole('button', { name: 'Set read-only' }).click();
  await expect(page.getByRole('heading', { name: business })).toContainText('Read-only');
  await user.goto(url('/dashboard'));
  await expect(user.getByText('This workspace is read-only')).toBeVisible();
  await user.screenshot({ path: 'test-results/admin/business-sees-read-only.png' });
  await user.close();
});

test('support access: the business allows it, support opens a read-only view, writes refused, the business sees and ends it', async ({
  page,
  browser,
}) => {
  const t = tenant(1);
  // The business's Admin allows support for 24 h (Settings -> Support access) and sees the banner.
  const bizCtx = await browser.newContext();
  const biz = await bizCtx.newPage();
  await signIn(biz, 1);
  await biz.goto(url('/settings#support'));
  await biz.getByLabel(/What is the problem/).fill('Stock figures look wrong');
  await biz.getByRole('button', { name: 'Let EziTrd support see my data for 24 hours' }).click();
  await expect(biz.getByText('EziTrd support can now see your data for 24 hours.')).toBeVisible();
  await biz.reload();
  await expect(biz.locator('.support-banner')).toContainText('EziTrd support can see your data until');

  // Support opens the business from the console: a new tab, the business's screens, read-only.
  await passwordStep(page, SUPPORT, PW);
  await page.getByLabel(/6-digit code/).fill(support.recovery[4]!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await menuLink(page, 'Businesses').click();
  await page.getByLabel('Search').fill(t.name);
  await page.getByRole('link', { name: t.name }).click();
  await expect(page.getByTestId('support-access')).toContainText('Problem: Stock figures look wrong');
  const [view] = await Promise.all([
    page.context().waitForEvent('page'),
    page.getByRole('button', { name: /Open read-only view/ }).click(),
  ]);
  await view.waitForURL(/\/dashboard/);
  await expect(view.locator('.support-banner')).toContainText(`EziTrd support view of ${t.name}: read-only`);
  await expect(view.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await view.screenshot({ path: 'test-results/admin/support-view.png' });
  await view.goto(url('/items'));
  await expect(view.locator('.support-banner')).toBeVisible();

  // A write from the support view is refused by the server, whatever the screen offers.
  await view.goto(url('/settings#support'));
  await view.getByRole('button', { name: 'End now' }).last().click();
  await expect(
    view.getByText('This is a read-only support view. Nothing can be changed here.'),
  ).toBeVisible();

  // The business sees what support opened, then ends access; the support tab stops at once.
  await biz.reload(); // same address with #support: goto() would only move to the anchor
  await expect(biz.getByRole('cell', { name: 'E2E support' }).first()).toBeVisible();
  await expect(biz.getByRole('cell', { name: 'items' }).first()).toBeVisible();
  await biz.screenshot({ path: 'test-results/admin/support-access-settings.png', fullPage: true });
  await biz.locator('.support-banner').getByRole('button', { name: 'End now' }).click();
  await expect(biz.locator('.support-banner')).toHaveCount(0);

  await view.goto(url('/items'));
  await expect(view.getByRole('heading', { name: 'This support view has ended' })).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('support-access')).toContainText('not allowed by the business');
  await bizCtx.close();
});

// D-155 step 6: the console on a phone and a tablet. On a phone the sidebar is a bar at the top with the menu as one
// row that scrolls sideways; no console page scrolls sideways, everything tapped is 44 px, field text 16 px.
// Screenshots of every console page at phone, tablet and computer size in test-results/phone/screens/console-*.
test('console on a phone and a tablet (upright, on its side): top bar menu, no page scrolls sideways, big enough to tap', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const page = await browser.newPage({ viewport: PHONE, isMobile: true, hasTouch: true });
  await passwordStep(page, OWNER, PW);
  await page.getByLabel(/6-digit code/).fill(owner.recovery[5]!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();

  // the menu sits above the page, not beside it
  const nav = (await page.getByRole('navigation', { name: 'Console menu' }).boundingBox())!;
  const h1 = (await page.getByRole('heading', { name: 'Overview', exact: true }).boundingBox())!;
  expect(h1.y).toBeGreaterThan(nav.y + nav.height - 1);
  expect(nav.width).toBeLessThanOrEqual(PHONE.width);
  // a menu entry far to the right is reached by sliding the row; the chosen page's entry stays in view
  await menuLink(page, 'Settings').click();
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await expect(menuLink(page, 'Settings')).toBeInViewport();
  await page.screenshot({ path: 'test-results/phone/console-menu.png' });

  await menuLink(page, 'Businesses').click();
  await page.getByRole('link', { name: tenant(0).name }).click();
  await expect(page.getByRole('heading', { name: tenant(0).name })).toBeVisible();
  const business = new URL(page.url()).pathname;
  const pages = [
    '/admin',
    '/admin/businesses',
    business,
    '/admin/signups',
    '/admin/income',
    '/admin/plans',
    '/admin/system',
    '/admin/audit',
    '/admin/staff',
    '/admin/settings',
  ];
  for (const size of [PHONE, TABLET, TABLET_WIDE]) {
    await page.setViewportSize(size);
    for (const path of pages) {
      await page.goto(url(path));
      await page.waitForLoadState('networkidle');
      await expect(page.locator('.adm-main h1').first()).toBeVisible();
      await wideText(page);
      const w = await pageWidth(page);
      const small = await page.evaluate(tooSmall, '.adm-nav a');
      expect({ size: size.width, path, ...w, small }).toEqual({
        size: size.width,
        path,
        scroll: w.client,
        client: w.client,
        small: [],
      });
      if (size === TABLET_WIDE) continue; // checked, no screenshots: the computer ones below look the same
      const file = path === business ? 'admin-business' : shotName(path);
      await page.screenshot({
        path: `test-results/phone/screens/console-${size === PHONE ? 'phone' : 'tablet'}/${file}.png`,
        fullPage: true,
      });
    }
  }
  // computer: a mouse screen of its own, with this session's cookies (still signed in)
  const desk = await browser.newContext({
    viewport: COMPUTER,
    storageState: await page.context().storageState(),
  });
  await page.context().close();
  const computer = await desk.newPage();
  for (const path of pages) {
    await computer.goto(url(path));
    await computer.waitForLoadState('networkidle');
    await expect(computer.locator('.adm-main h1').first()).toBeVisible();
    const file = path === business ? 'admin-business' : shotName(path);
    await computer.screenshot({
      path: `test-results/phone/screens/console-computer/${file}.png`,
      fullPage: true,
    });
  }
  await desk.close();
});
