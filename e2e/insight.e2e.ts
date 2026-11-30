// Phase 5 screens on tenant 0: an item with a minimum and no stock becomes an out-of-stock reminder after the
// scheduled job runs; it shows on the dashboard, in the header count and on the Reminders page; "Mark read"
// lowers the count; the three reports open; Settings -> Reminders turns the reminder off (gone at once) and on
// again; tenant B never sees it.
import { expect, test, type Page } from '@playwright/test';
import { signIn, tenant, url } from './support/helpers';
import { runJobs } from './support/jobs';

test.describe.configure({ mode: 'serial' });

const go = (p: Page, path: string, i: 0 | 1 = 0) => p.goto(url(tenant(i).subdomain, path));
const REMINDER = 'Out of stock: P5 Desk lamp (Main store)';

let page: Page;
const errors: string[] = [];

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, 0);
});
test.afterAll(async () => {
  expect(errors).toEqual([]);
  await page.close();
});

test('setup: an item with a minimum of 5 in Main store and no stock', async () => {
  await go(page, '/items');
  await page.getByLabel('Add category').fill('Phase5 goods');
  await page.getByRole('button', { name: 'Add category' }).click();
  await expect(page.getByRole('heading', { name: 'Category: Phase5 goods' })).toBeVisible();
  await page.getByRole('link', { name: 'New item' }).click();
  await page.getByLabel('SKU').fill('P5-LAMP');
  await page.getByLabel('Name', { exact: true }).fill('P5 Desk lamp');
  await page.getByRole('button', { name: 'Add store' }).click();
  await page.getByLabel('Minimum').fill('5');
  await page.getByRole('button', { name: 'Create item' }).click();
  await expect(page).toHaveURL(/\/items\/[0-9a-f-]{36}$/);
  expect(runJobs()).toMatch(/reminders opened [1-9]/);
});

test('dashboard shows the stock alert; the header shows unread reminders', async () => {
  await go(page, '/dashboard');
  const alerts = page.locator('.card', { has: page.getByRole('heading', { name: /^Stock alerts/ }) });
  await expect(alerts.getByRole('row', { name: /P5 Desk lamp/ })).toContainText('Out of stock');
  await expect(page.getByRole('heading', { name: 'Fast movers, last 30 days' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Deliveries waiting/ })).toBeVisible();
  await expect(page.getByText('Cash to collect (ETB)')).toBeVisible();
  // D-146: sales over a chosen period; the labels follow the figures shown
  await expect(page.getByText('Sales, last 30 days')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sales per day' })).toBeVisible();
  await page.getByRole('group', { name: 'Period' }).getByRole('button', { name: '13 weeks' }).click();
  await expect(page.getByText('Sales, last 13 weeks')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sales per week' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Top customers' })).toBeVisible();
  await expect(page.getByRole('link', { name: /^Reminders, [1-9]\d* unread$/ })).toBeVisible();
  await page.screenshot({ path: 'test-results/phase5/dashboard.png', fullPage: true });
});

test('Reminders page: the reminder links to the item; Mark read lowers the count', async () => {
  await page.getByRole('link', { name: /^Reminders, \d+ unread$/ }).click();
  await expect(page.getByRole('heading', { name: 'Reminders' })).toBeVisible();
  const item = page.locator('.notes li', { hasText: REMINDER });
  await expect(item).toContainText('None left in Main store.');
  await expect(item.getByRole('link', { name: REMINDER })).toHaveAttribute('href', /\/items\/[0-9a-f-]{36}$/);
  const before = Number(
    /(\d+) unread/.exec((await page.locator('.bell').getAttribute('aria-label')) ?? '')![1],
  );
  await item.getByRole('button', { name: 'Mark read' }).click();
  await expect(item.getByRole('button', { name: 'Mark read' })).toHaveCount(0);
  await expect(page.locator('.bell')).toHaveAttribute('aria-label', `Reminders, ${before - 1} unread`);
  await page.screenshot({ path: 'test-results/phase5/reminders.png', fullPage: true });
});

test('reports: fast movers, ABC and slow stock open', async () => {
  await go(page, '/reports');
  await expect(page.getByRole('columnheader', { name: 'Days of cover' })).toBeVisible();
  await page.getByRole('tab', { name: 'ABC classification' }).click();
  await expect(page.getByRole('columnheader', { name: 'Cumulative' })).toBeVisible();
  await page.screenshot({ path: 'test-results/phase5/reports-abc.png', fullPage: true });
  await page.getByRole('tab', { name: 'Slow and dead stock' }).click();
  await expect(page.getByRole('columnheader', { name: 'Days without a sale' })).toBeVisible();
  await page.screenshot({ path: 'test-results/phase5/reports-slow.png', fullPage: true });
  await page.getByLabel('Dead after (days)').fill('10');
  await page.getByLabel('Slow after (days without a sale)').fill('20');
  await expect(page.locator('.error')).toContainText('"Dead after" must be more days than "slow after"');
});

test('Settings -> Reminders: off clears the reminder at once; on brings it back', async () => {
  await go(page, '/settings');
  const form = page.locator('form', { has: page.getByRole('heading', { name: 'Reminders' }) });
  await form.screenshot({ path: 'test-results/phase5/settings-reminders.png' });
  await form.getByLabel('Out of stock: on').uncheck();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('status')).toHaveText('Reminder settings saved.');
  await go(page, '/notifications');
  await expect(page.getByRole('heading', { name: 'Reminders' })).toBeVisible();
  await expect(page.locator('.notes li', { hasText: REMINDER })).toHaveCount(0);

  await go(page, '/settings');
  await form.getByLabel('Out of stock: on').check();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('status')).toHaveText('Reminder settings saved.');
  await go(page, '/notifications');
  await expect(page.locator('.notes li', { hasText: REMINDER })).toHaveCount(1);
});

test('tenant B never sees tenant A reminders', async ({ browser }) => {
  const b = await browser.newPage();
  await signIn(b, 1);
  await b.goto(url(tenant(1).subdomain, '/notifications'));
  await expect(b.getByRole('heading', { name: 'Reminders' })).toBeVisible();
  await expect(b.getByText('P5 Desk lamp')).toHaveCount(0);
  await b.goto(url(tenant(1).subdomain, '/dashboard'));
  await expect(b.getByRole('heading', { name: /^Stock alerts/ })).toBeVisible();
  await expect(b.getByText('P5 Desk lamp')).toHaveCount(0);
  await b.close();
});
