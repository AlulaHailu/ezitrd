// D-142: Settings -> Your data downloads one ZIP of CSV files through the real Next.js route; the archive holds
// only the signed-in tenant's rows and no password hashes.
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { unzipFiles } from '../packages/api/src/services/zip';
import { signIn, tenant, url } from './support/helpers';

test('Admin downloads all data as a ZIP of CSV files', async ({ page }) => {
  await signIn(page, 0);
  await page.goto(url(tenant(0).subdomain, '/settings'));
  await expect(page.getByRole('heading', { name: 'Your data' })).toBeVisible();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download all data (ZIP)' }).click(),
  ]);
  const name = file.suggestedFilename();
  expect(name.startsWith(`ezitrd-${tenant(0).subdomain}-`) && name.endsWith('.zip')).toBe(true);
  await expect(page.getByText('Download started')).toBeVisible();

  const entries = unzipFiles(readFileSync(await file.path()));
  const names = entries.map((e) => e.name);
  expect(names).toEqual(
    expect.arrayContaining(['README.txt', 'tenant.csv', 'item.csv', 'sale.csv', 'audit_log.csv']),
  );
  const all = entries.map((e) => e.data.toString('utf8')).join(' ');
  expect(all).toContain(tenant(0).subdomain);
  expect(all).not.toContain(tenant(1).subdomain);
  expect(all).not.toMatch(/\$argon2/);
  await page.screenshot({ path: 'test-results/export/settings-your-data.png', fullPage: true });
});
