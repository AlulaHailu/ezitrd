// The ezitrd.com landing site and self-signup (D-147), in a real browser against the production build.
// D-152: one address (http://localhost:3100) for the landing page, signup and every business's app.
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { WEB_PORT } from './global-setup';
import { emailLink, signInAs } from './support/helpers';
import { closeSql, tenantsNamed } from './support/sql';

const APEX = `http://localhost:${WEB_PORT}`;
const uniq = (p: string) => `${p}-${randomBytes(3).toString('hex')}`;
const SHOTS = 'test-results/landing';
test.afterAll(closeSql);

/** Fails the test on any page error, CSP violation or request to another site (fonts must be self-hosted). */
function watch(page: Page) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`);
  });
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!u.hostname.endsWith('localhost') && u.protocol !== 'data:')
      problems.push(`external request: ${r.url()}`);
  });
  return problems;
}

async function fillSignup(
  page: Page,
  f: { business: string; name: string; email: string },
) {
  const form = page.locator('#signupForm');
  await form.getByLabel('Business name').fill(f.business);
  await form.getByLabel('Your name').fill(f.name);
  await form.getByLabel('Email').fill(f.email);
  await form.locator('#terms').check();
}

test('landing page: loads with self-hosted fonts, no errors; English and Amharic', async ({ page }) => {
  const problems = watch(page);
  const res = await page.goto(`${APEX}/`);
  expect(res!.status()).toBe(200);
  expect(res!.headers()['content-security-policy']).toContain("font-src 'self'");
  await expect(page).toHaveTitle(/EziTrd/);
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', `${APEX}/`);
  // D-152: no workspace address to choose.
  await expect(page.locator('#signupForm [data-field="workspace"]')).toHaveCount(0);
  expect(await page.evaluate(() => document.fonts.check('16px Inter'))).toBe(true);
  await page.screenshot({ path: `${SHOTS}/landing-en.png` });

  await page.getByRole('button', { name: 'አማ' }).first().click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'am');
  await expect(page.locator('#signupForm [data-i18n="p1"]')).toHaveText('እንዴት መጀመር ይፈልጋሉ?');
  await page.getByRole('button', { name: 'EN' }).first().click();

  await page.goto(`${APEX}/am`);
  await expect(page.locator('html')).toHaveAttribute('lang', 'am');
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', `${APEX}/am`);
  await page.screenshot({ path: `${SHOTS}/landing-am.png` });
  expect(problems).toEqual([]);
});

test('trial signup: form -> email link -> confirm -> choose password -> sign in to the new workspace', async ({
  page,
}) => {
  const problems = watch(page);
  const ws = uniq('trial');
  const email = `${ws}@example.com`;
  const business = `Abebe Trading ${ws}`;
  await page.goto(`${APEX}/#start`);
  await fillSignup(page, { business, name: 'Abebe Kebede', email });
  await expect(page.locator('#plan')).toHaveValue('trial');
  await page.locator('#signupBtn').click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await expect(page.locator('#doneTrial')).toBeVisible();
  await expect(page.locator('#doneWs')).toHaveText(business);

  // Opening the link changes nothing until the button is pressed (mail scanners open links).
  await page.goto(await emailLink(email, '/signup/confirm'));
  await expect(page).toHaveURL(`${APEX}/signup/confirm`); // token taken out of the address bar
  await expect(page.getByRole('heading', { name: 'Confirm your email' })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm my email' }).click();
  await expect(page.getByRole('heading', { name: 'Your workspace is ready' })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/confirm-trial.png` });

  await page.getByRole('link', { name: 'Choose my password' }).click();
  await expect(page).toHaveURL(new RegExp(`^${APEX}/accept-invite`)); // same address (D-152)
  await page.getByLabel('New password (at least 10 characters)').fill('trial password 1');
  await page.getByLabel('Repeat new password').fill('trial password 1');
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByRole('status')).toHaveText('Your account is ready.');

  await signInAs(page, email, 'trial password 1');
  await expect(page.getByRole('navigation').getByRole('link', { name: 'Dashboard' })).toBeVisible();
  await expect(page.locator('.brandrow')).toContainText(business);
  expect(problems.filter((p) => !p.startsWith('console:'))).toEqual([]);
});

test('signup checks the fields before sending; the same business name twice gives two workspaces', async ({
  page,
}) => {
  await page.goto(`${APEX}/#start`);
  await page.locator('#signupBtn').click();
  await expect(page.locator('[data-field="business"] [data-err]')).toHaveText('Enter your business name.');
  await expect(page.locator('[data-field="email"] [data-err]')).toHaveText('Enter a valid email address.');

  // No address to be "taken" any more (D-152): a second business with an existing name is fine.
  const name = `Twin Traders ${uniq('t')}`;
  for (const who of ['first', 'second']) {
    const email = `${uniq(who)}@example.com`;
    await page.goto(`${APEX}/#start`);
    await fillSignup(page, { business: name, name: who, email });
    await page.locator('#signupBtn').click();
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    await page.goto(await emailLink(email, '/signup/confirm'));
    await page.getByRole('button', { name: 'Confirm my email' }).click();
    await expect(page.getByRole('heading', { name: 'Your workspace is ready' })).toBeVisible();
  }
  const codes = await tenantsNamed(name);
  expect(codes).toHaveLength(2);
  expect(new Set(codes).size).toBe(2);
});

test('pay-first signup: confirm holds the signup and shows the amount; no workspace yet', async ({
  page,
}) => {
  const ws = uniq('paid');
  const email = `${ws}@example.com`;
  const business = `Selam Import ${ws}`;
  await page.goto(`${APEX}/#start`);
  await fillSignup(page, { business, name: 'Selam', email });
  await page.locator('#plan').selectOption('business:year');
  await page.locator('#signupBtn').click();
  await expect(page.locator('#donePaid')).toBeVisible();
  await expect(page.locator('#doneTrial')).toBeHidden();

  await page.goto(await emailLink(email, '/signup/confirm'));
  await page.getByRole('button', { name: 'Confirm my email' }).click();
  await expect(page.getByRole('heading', { name: 'Your email is confirmed' })).toBeVisible();
  await expect(page.locator('#paidPlan')).toHaveText('Business, paid yearly');
  await expect(page.locator('#paidAmount')).toHaveText('ETB 24,900.00 a year');
  await page.screenshot({ path: `${SHOTS}/confirm-paid.png` });

  // The workspace does not exist until billing:activate.
  expect(await tenantsNamed(business)).toEqual([]);
});

test('log in from ezitrd.com: every Log in link goes to /login on the same address; /workspace too', async ({
  page,
}) => {
  await page.goto(`${APEX}/`);
  await page.locator('#loginLink').click();
  await expect(page).toHaveURL(`${APEX}/login`);
  await expect(page.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible();

  // Old links and bookmarks of the address page land on sign-in.
  await page.goto(`${APEX}/workspace`);
  await expect(page).toHaveURL(`${APEX}/login`);
  // The landing page stays at / (no business is chosen by the address).
  const res = await page.goto(`${APEX}/`);
  expect(res!.status()).toBe(200);
  await expect(page).toHaveTitle(/EziTrd/);
});

test('phone width (390 px): no sideways scrolling, menu opens', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto(`${APEX}/`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.locator('#menuToggle').click();
  await expect(page.locator('#nav')).toHaveClass(/open/);
  await page.screenshot({ path: `${SHOTS}/landing-390.png`, fullPage: false });
  await ctx.close();
});
