// Ethiopian dates on screens (D-04, D-110), tenant 0: Settings -> Preferences switches the calendar, dates are
// then shown as "Hidar 14, 2019" and entered with day / month / year lists, while the API still stores
// Gregorian. Pagume 6 exists only in a leap year (2015 E.C. = ends 11 Sep 2023); changing the year to 2016
// moves the day to Pagume 5. The calendar is switched back to Gregorian at the end for the other files.
import { expect, test, type Page } from '@playwright/test';
import { formatEthiopian, toEthiopian, ETHIOPIAN_MONTHS } from '../packages/shared/src/ethiopic';
import { signIn, tenant, url } from './support/helpers';

test.describe.configure({ mode: 'serial' });

const go = (p: Page, path: string) => p.goto(url(tenant(0).subdomain, path));
const p2 = (n: number) => String(n).padStart(2, '0');
const now = new Date();
const todayIso = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`;

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await signIn(page, 0);
});

test.afterAll(async () => {
  await page.close();
});

const prefsForm = () => page.locator('form', { has: page.getByRole('heading', { name: 'Preferences' }) });
const stockForm = () =>
  page.locator('form', { has: page.getByRole('heading', { name: 'Stock', exact: true }) });
const LOCK = 'Books closed up to and including (optional)';

test('switch to the Ethiopian calendar in Settings -> Preferences', async () => {
  await go(page, '/settings');
  const form = prefsForm();
  await expect(form.getByText(`Ethiopian — today is ${formatEthiopian(todayIso)}`)).toBeVisible({
    timeout: 15_000,
  }); // first page after server start can be slow
  await form.getByRole('radio', { name: /Ethiopian/ }).check();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('status')).toHaveText('Preferences saved.');
  // Every date field on the page switched at once, without signing in again.
  await expect(stockForm().getByLabel(`${LOCK} month`)).toBeVisible();
});

test('Pagume 6 in a leap year, clamped to Pagume 5 in a common year, stored as Gregorian', async () => {
  const f = stockForm();
  await f.getByLabel(`${LOCK} year`).selectOption('2015');
  await f.getByLabel(`${LOCK} month`).selectOption({ label: 'Pagume' });
  await expect(f.getByLabel(`${LOCK} day`).locator('option')).toHaveCount(7); // "Day" + 1..6
  await f.getByLabel(`${LOCK} day`).selectOption('6');
  await expect(f.getByTestId('gregorian-equivalent')).toHaveText('= 2023-09-11 (Gregorian)');

  await f.getByLabel(`${LOCK} year`).selectOption('2016');
  await expect(f.getByLabel(`${LOCK} day`)).toHaveValue('5');
  await expect(f.getByTestId('gregorian-equivalent')).toHaveText('= 2024-09-10 (Gregorian)');

  await f.getByLabel(`${LOCK} year`).selectOption('2015');
  await f.getByLabel(`${LOCK} day`).selectOption('6');
  await f.getByRole('button', { name: 'Save' }).click();
  await expect(f.getByRole('status')).toHaveText('Stock settings saved.');

  // What the server stored: Gregorian.
  const stored = await page.evaluate(async () => {
    const r = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' });
    const { accessToken } = (await r.json()) as { accessToken: string };
    const s = await fetch('/api/settings/stock', { headers: { authorization: `Bearer ${accessToken}` } });
    return ((await s.json()) as { periodLockedUntil: string | null }).periodLockedUntil;
  });
  expect(stored).toBe('2023-09-11');

  // After a reload the lists show it again; then clear it (no day = no date) so other tests are not locked.
  await page.reload();
  await expect(stockForm().getByLabel(`${LOCK} day`)).toHaveValue('6');
  await expect(stockForm().getByLabel(`${LOCK} month`)).toHaveValue('13');
  await expect(stockForm().getByLabel(`${LOCK} year`)).toHaveValue('2015');
  await stockForm().getByLabel(`${LOCK} day`).selectOption('');
  await stockForm().getByRole('button', { name: 'Save' }).click();
  await expect(stockForm().getByRole('status')).toHaveText('Stock settings saved.');
});

test('a new document starts on today in Ethiopian; lists and timestamps show Ethiopian dates', async () => {
  const e = toEthiopian(todayIso);
  await go(page, '/adjustments/new');
  await expect(page.getByLabel('Date day')).toHaveValue(String(e.day));
  await expect(page.getByLabel('Date month')).toHaveValue(String(e.month));
  await expect(page.getByLabel('Date year')).toHaveValue(String(e.year));
  await expect(page.getByTestId('gregorian-equivalent')).toHaveText(`= ${todayIso} (Gregorian)`);

  await go(page, '/users');
  const owner = page.getByRole('row').filter({ hasText: tenant(0).email });
  await expect(owner).toContainText(`${ETHIOPIAN_MONTHS[e.month - 1]} ${e.day}, ${e.year}`);
});

test('switch back to Gregorian: the browser date picker returns', async () => {
  await go(page, '/settings');
  await prefsForm()
    .getByRole('radio', { name: /Gregorian/ })
    .check();
  await prefsForm().getByRole('button', { name: 'Save' }).click();
  await expect(prefsForm().getByRole('status')).toHaveText('Preferences saved.');
  await expect(stockForm().getByLabel(LOCK, { exact: true })).toHaveAttribute('type', 'date');
  await expect(stockForm().getByLabel(LOCK, { exact: true })).toHaveValue('');
});
