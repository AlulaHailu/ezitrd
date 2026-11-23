// Phase 1 flows in the browser, tenant 0 (docs/07 Phase 1 acceptance):
//   - the Admin invites a Sales user; the invite link (from the email) sets a password; the Sales user signs in
//     and has no Users / Settings menu, and /settings says "No access";
//   - forgot password -> reset link -> new password; other devices are signed out, the old password stops working;
//   - D-83 idle timeout: the 1-minute warning, "Stay signed in" keeps the session, then sign-out after 15 minutes.
// A separate Sales user is used so the shared tenant logins of the other files never change.
// Time: the browser clock is fast-forwarded (Playwright clock) and the server session is aged by the same amount
// in the database, so both sides agree that the minutes have passed.
import { expect, test, type Page } from '@playwright/test';
import { emailLink, signIn, signInAs, tenant, url } from './support/helpers';
import { ageSessions, closeSql } from './support/sql';

test.describe.configure({ mode: 'serial' });

const SALES = {
  name: 'Sara Sales',
  email: 'sara.sales@example.com',
  pw: 'first password 123',
  pw2: 'second password 456',
};
const sub = () => tenant(0).subdomain;
let salesPage: Page;

test.afterAll(async () => {
  await salesPage?.close();
  await closeSql();
});

test('Admin invites a Sales user, who sets a password and has no Users or Settings', async ({ browser }) => {
  const admin = await browser.newPage();
  await signIn(admin, 0);
  await admin.goto(url(sub(), '/users'));
  await admin.getByLabel('Full name').fill(SALES.name);
  await admin.getByLabel('Email').fill(SALES.email);
  await admin.getByLabel('Role', { exact: true }).selectOption({ label: 'Sales' });
  await admin.getByRole('button', { name: 'Send invite' }).click();
  await expect(admin.getByRole('status')).toHaveText(`Invite sent to ${SALES.email}.`);
  await expect(admin.getByRole('row').filter({ hasText: SALES.email })).toContainText('invited');
  await admin.close();

  // The Sales user, in their own browser.
  const ctx = await browser.newContext();
  salesPage = await ctx.newPage();
  await salesPage.goto(await emailLink(SALES.email, '/accept-invite'));
  await expect(salesPage.getByRole('heading', { name: 'Welcome — choose your password' })).toBeVisible();
  await salesPage.getByLabel('New password (at least 10 characters)').fill(SALES.pw);
  await salesPage.getByLabel('Repeat new password').fill(SALES.pw);
  await salesPage.getByRole('button', { name: 'Save password' }).click();
  await expect(salesPage.getByRole('status')).toHaveText('Your account is ready.');

  await signInAs(salesPage, sub(), SALES.email, SALES.pw);
  const nav = salesPage.getByRole('navigation');
  await expect(nav.getByRole('link', { name: 'Dashboard' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Users' })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await salesPage.goto(url(sub(), '/settings'));
  await expect(salesPage.getByRole('heading', { name: 'No access' })).toBeVisible();
  await salesPage.goto(url(sub(), '/users'));
  await expect(salesPage.getByRole('heading', { name: 'No access' })).toBeVisible();
});

test('forgot password: reset link, new password, other devices signed out, old password refused', async ({
  browser,
}) => {
  const page = await browser.newPage();
  await page.goto(url(sub(), '/forgot-password'));
  await page.getByLabel('Email').fill(SALES.email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('status')).toBeVisible();

  await page.goto(await emailLink(SALES.email, '/reset-password'));
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await page.getByLabel('New password (at least 10 characters)').fill(SALES.pw2);
  await page.getByLabel('Repeat new password').fill(SALES.pw2);
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByRole('status')).toHaveText(
    'Your password has been changed. Other devices have been signed out.',
  );

  // The browser signed in with the old password is out: its next page lands on sign-in.
  await salesPage.goto(url(sub(), '/items'));
  await expect(salesPage).toHaveURL(/\/login/);

  await page.goto(url(sub(), '/login'));
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(SALES.email);
  await page.getByLabel('Password').fill(SALES.pw);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible(); // wrong password, or the login limit: refused either way
  await signInAs(page, sub(), SALES.email, SALES.pw2);
  await page.close();
});

test('idle: warning after 14 minutes, "Stay signed in" keeps the session, signed out after 15 more', async ({
  browser,
}) => {
  const page = await browser.newPage();
  await page.clock.install();
  await signInAs(page, sub(), SALES.email, SALES.pw2);
  await expect(page).toHaveURL(/\/dashboard/);
  const warning = page.getByRole('alertdialog');
  await expect(warning).toHaveCount(0);

  await ageSessions(sub(), SALES.email, 14);
  await page.clock.fastForward('14:00');
  await expect(warning).toContainText(/You will be signed out in \d+ seconds/);

  await warning.getByRole('button', { name: 'Stay signed in' }).click();
  await expect(warning).toHaveCount(0);
  await page.clock.fastForward('02:00');
  await expect(warning).toHaveCount(0); // the click was activity: a full 15 minutes again
  await expect(page).toHaveURL(/\/dashboard/);

  await ageSessions(sub(), SALES.email, 16);
  await page.clock.fastForward('14:00');
  await expect(page).toHaveURL(/\/login\?reason=idle/);
  await expect(page.getByRole('status')).toHaveText('You were signed out after 15 minutes of inactivity.');
  await page.close();
});
