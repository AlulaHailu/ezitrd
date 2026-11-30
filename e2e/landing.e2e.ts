// The ezitrd.com landing site and self-signup (D-147), in a real browser against the production build.
// Apex here = http://localhost:3100 (BASE_DOMAIN=localhost); tenants are <name>.localhost:3100.
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { WEB_PORT } from './global-setup';
import { emailLink, signInAs, tenant, url } from './support/helpers';

const APEX = `http://localhost:${WEB_PORT}`;
const uniq = (p: string) => `${p}-${randomBytes(3).toString('hex')}`;
const SHOTS = 'test-results/landing';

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
  f: { business: string; name: string; email: string; workspace: string },
) {
  const form = page.locator('#signupForm');
  await form.getByLabel('Business name').fill(f.business);
  await form.getByLabel('Your name').fill(f.name);
  await form.getByLabel('Email').fill(f.email);
  await form.getByLabel('Your workspace address').fill(f.workspace);
  await form.locator('#terms').check();
}

test('landing page: loads with self-hosted fonts, no errors; English and Amharic', async ({ page }) => {
  const problems = watch(page);
  const res = await page.goto(`${APEX}/`);
  expect(res!.status()).toBe(200);
  expect(res!.headers()['content-security-policy']).toContain("font-src 'self'");
  await expect(page).toHaveTitle(/EziTrd/);
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', `${APEX}/`);
  // The address box suffix follows the server's domain.
  await expect(page.locator('#signupForm .ws-input > span')).toHaveText(`.localhost:${WEB_PORT}`);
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
  await page.goto(`${APEX}/#start`);
  await fillSignup(page, { business: 'Abebe Trading PLC', name: 'Abebe Kebede', email, workspace: ws });
  await expect(page.locator('#plan')).toHaveValue('trial');
  await page.locator('#signupBtn').click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await expect(page.locator('#doneTrial')).toBeVisible();

  // Opening the link changes nothing until the button is pressed (mail scanners open links).
  await page.goto(await emailLink(email, '/signup/confirm'));
  await expect(page).toHaveURL(`${APEX}/signup/confirm`); // token taken out of the address bar
  await expect(page.getByRole('heading', { name: 'Confirm your email' })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm my email' }).click();
  await expect(page.getByRole('heading', { name: 'Your workspace is ready' })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/confirm-trial.png` });

  await page.getByRole('link', { name: 'Choose my password' }).click();
  await expect(page).toHaveURL(new RegExp(`^http://${ws}\\.localhost:${WEB_PORT}/accept-invite`));
  await page.getByLabel('New password (at least 10 characters)').fill('trial password 1');
  await page.getByLabel('Repeat new password').fill('trial password 1');
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByRole('status')).toHaveText('Your account is ready.');

  await signInAs(page, ws, email, 'trial password 1');
  await expect(page.getByRole('navigation').getByRole('link', { name: 'Dashboard' })).toBeVisible();
  expect(problems.filter((p) => !p.startsWith('console:'))).toEqual([]);
});

test('signup refuses a taken address under the field, and a bad one before sending', async ({ page }) => {
  await page.goto(`${APEX}/#start`);
  await fillSignup(page, {
    business: 'Copy Cat',
    name: 'Someone',
    email: `${uniq('cc')}@example.com`,
    workspace: tenant(0).subdomain,
  });
  await page.locator('#signupBtn').click();
  const field = page.locator('[data-field="workspace"]');
  await expect(field.locator('[data-err]')).toHaveText('That address is taken. Try another.');

  await page.locator('#workspace').fill('9lives');
  await page.locator('#signupBtn').click();
  await expect(field.locator('[data-err]')).toHaveText('Start with a letter.');
  await page.locator('#workspace').fill('admin'); // reserved: only the server knows the list
  await page.locator('#signupBtn').click();
  await expect(field.locator('[data-err]')).toHaveText('That address is taken. Try another.');
});

test('pay-first signup: confirm holds the address and shows the amount; no workspace yet', async ({
  page,
}) => {
  const ws = uniq('paid');
  const email = `${ws}@example.com`;
  await page.goto(`${APEX}/#start`);
  await fillSignup(page, { business: 'Selam Import', name: 'Selam', email, workspace: ws });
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
  await page.goto(url(ws, '/login'));
  await expect(page.getByRole('heading', { name: 'Workspace not found' })).toBeVisible();
});

test('log in from ezitrd.com: workspace address -> that workspace /login; find my workspace', async ({
  page,
}) => {
  await page.goto(`${APEX}/workspace`);
  await page.getByLabel('Workspace address').fill(`${tenant(0).subdomain}.localhost:${WEB_PORT}`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(url(tenant(0).subdomain, '/login'));

  // Remembered on this device: the landing page's Log in goes straight there.
  await page.goto(`${APEX}/`);
  await expect(page.locator('#loginWs')).toHaveText(tenant(0).subdomain);

  await page.goto(`${APEX}/workspace#find`);
  await page.getByLabel('Email').fill(tenant(0).email);
  await page.getByRole('button', { name: 'Email me my workspaces' }).click();
  await expect(page.getByText('Check your email')).toBeVisible();
  expect(await emailLink(tenant(0).email, `${tenant(0).subdomain}.localhost`)).toContain('/login');
});

test('tenant addresses keep the app: / goes to the app, /am is not there, /workspace goes to ezitrd.com', async ({
  page,
}) => {
  await page.goto(url(tenant(0).subdomain, '/'));
  await expect(page).toHaveURL(/\/login|\/dashboard/);
  // Through the browser: Node's own request client cannot resolve *.localhost, Chromium can.
  const am = await page.goto(url(tenant(0).subdomain, '/am'));
  expect(am!.status()).toBe(404);
  await page.goto(url('nobody-here', '/workspace'));
  await expect(page).toHaveURL(`${APEX}/workspace`);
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
