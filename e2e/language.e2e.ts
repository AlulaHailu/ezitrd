// D-149: the screen language. Tenant 1's Admin picks አማ on the sign-in page, signs in, and the choice is
// saved to the account (survives a reload); EN switches back. Checks the plumbing (<html lang>, the switch, the
// cookie, the account, the Ethiopic font) and, since step 4, that the screens really show the Amharic texts.
import { expect, test } from '@playwright/test';
import { t as text } from '../packages/shared/src/i18n';
import { signInAs, tenant, url } from './support/helpers';

// Screens looked at in Amharic (screenshots in test-results/language/ for the owner's review).
const SCREENS = [
  '/dashboard',
  '/items',
  '/sales/new',
  '/purchases/new',
  '/stock',
  '/receivables',
  '/settings',
];

test('language switch: sign-in page -> account -> back to English', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const t = tenant(1);
  const html = page.locator('html');

  await page.goto(url(t.subdomain, '/login'));
  await page.waitForLoadState('networkidle');
  const switcher = page.getByRole('group', { name: 'Language' });
  await expect(switcher.getByRole('button', { name: 'EN' })).toHaveAttribute('aria-pressed', 'true');
  await switcher.getByRole('button', { name: 'አማ' }).click();
  await expect(html).toHaveAttribute('lang', 'am');
  // The switch's own label is already in the dictionary.
  await expect(page.getByRole('group', { name: 'ቋንቋ' })).toBeVisible();
  expect((await context.cookies()).find((c) => c.name === 'ezitrd_lang')?.value).toBe('am');

  await expect(
    page.getByRole('heading', { name: text('am', 'login.list.signInToYourWorkspace') }),
  ).toBeVisible();

  await signInAs(page, t.subdomain, t.email, t.password, 'am');
  const header = page.getByRole('group', { name: 'ቋንቋ' });
  await expect(header.getByRole('button', { name: 'አማ' })).toHaveAttribute('aria-pressed', 'true');
  await expect(html).toHaveAttribute('lang', 'am');
  // The Ethiopic font is served by us and used (CSP font-src 'self').
  await expect
    .poll(() =>
      page.evaluate(async () => (await document.fonts.load('14px "Noto Sans Ethiopic"', 'አማ')).length),
    )
    .toBeGreaterThan(0);
  await page.screenshot({ path: 'test-results/language/header-am.png' });

  // The menu is in Amharic and none of its English names are left.
  const menu = page.getByRole('navigation', { name: text('am', 'layout.main') });
  await expect(menu.getByRole('link', { name: text('am', 'layout.dashboard') })).toBeVisible();
  await expect(menu.getByRole('link', { name: text('am', 'common.sales'), exact: true })).toBeVisible();
  for (const key of ['layout.dashboard', 'common.sales', 'common.purchases', 'layout.settings'] as const) {
    await expect(menu.getByRole('link', { name: text('en', key), exact: true })).toHaveCount(0);
  }
  for (const path of SCREENS) {
    await page.goto(url(t.subdomain, path));
    await page.waitForLoadState('networkidle');
    await expect(page.locator('h1').first()).toContainText(/[ሀ-᎟]/);
    await page.screenshot({
      path: `test-results/language/am${path.replaceAll('/', '-')}.png`,
      fullPage: true,
    });
  }

  // Saved on the account: a reload (new session payload from the server) keeps Amharic.
  await page.reload();
  await expect(page.getByRole('group', { name: 'ቋንቋ' }).getByRole('button', { name: 'አማ' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await page.getByRole('group', { name: 'ቋንቋ' }).getByRole('button', { name: 'EN' }).click();
  await expect(html).toHaveAttribute('lang', 'en');
  await page.reload();
  await expect(
    page.getByRole('group', { name: 'Language' }).getByRole('button', { name: 'EN' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await context.close();
});
