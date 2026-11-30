// D-149 step 1: the screen language. Tenant 1's Admin picks አማ on the sign-in page, signs in, and the choice is
// saved to the account (survives a reload); EN switches back. The texts themselves are moved to the dictionary in
// step 2, so this checks the plumbing: <html lang>, the switch, the cookie, the account, the Ethiopic font.
import { expect, test } from '@playwright/test';
import { signInAs, tenant, url } from './support/helpers';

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

  await signInAs(page, t.subdomain, t.email, t.password);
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
