// Phase 2 screens not covered by catalog.e2e.ts: stores and units, CSV import (errors per line, all or
// nothing), customers with groups and a group price on an item, vendors (deactivate / show inactive).
// Runs on the second tenant so it does not depend on catalog.e2e.ts.
import { expect, test, type Page } from '@playwright/test';
import { acceptDialogs, signIn, tenant, url } from './support/helpers';

test.describe.configure({ mode: 'serial' });

const go = (page: Page, path: string) => page.goto(url(tenant(1).subdomain, path));
const notice = (page: Page) => page.getByRole('status');
const csv = (name: string, text: string) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });

test.beforeEach(async ({ page }) => {
  await acceptDialogs(page);
  await signIn(page, 1);
});

test('stores and units', async ({ page }) => {
  await go(page, '/stores');
  const unitForm = page.locator('form', { has: page.getByRole('button', { name: 'Add unit' }) });
  await unitForm.getByLabel('Code').fill('crt');
  await unitForm.getByLabel('Name').fill('Carton');
  await unitForm.getByRole('button', { name: 'Add unit' }).click();
  await expect(notice(page)).toHaveText('Unit crt added.');
  await expect(page.getByRole('cell', { name: 'crt', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'New store' }).click();
  const storeForm = page.locator('form', { has: page.getByRole('heading', { name: 'New store' }) });
  await storeForm.getByLabel('Code').fill('WH2');
  await storeForm.getByLabel('Name').fill('Bole warehouse');
  await storeForm.getByRole('button', { name: 'Add store' }).click();
  await expect(notice(page)).toHaveText('Store "Bole warehouse" added.');
  await expect(page.getByRole('cell', { name: 'Bole warehouse' })).toBeVisible();
});

test('import reports a bad row by line and saves nothing, then imports all rows', async ({ page }) => {
  await go(page, '/items');
  await page.getByLabel('Add category').fill('Tools');
  await page.getByRole('button', { name: 'Add category' }).click();
  await expect(page.getByRole('heading', { name: 'Category: Tools' })).toBeVisible();

  await go(page, '/import');
  const file = page.getByLabel('CSV file (UTF-8, first row = column names)');
  const header = 'sku,name,category,base_unit,default_price\n';
  await file.setInputFiles(
    csv(
      'bad.csv',
      `${header}T-1,Hammer,Tools,pcs,350\nT-2,Wrench,Tools,pcs,420.50\nT-3,Saw,Nonsense,pcs,600\n`,
    ),
  );
  await page.getByRole('button', { name: 'Check file' }).click();
  await expect(page.getByText('1 of 3 rows have errors')).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Nonsense' }).getByRole('cell').first()).toHaveText(
    '4',
  );
  await expect(page.getByRole('button', { name: /^Import/ })).toHaveCount(0);

  await go(page, '/items');
  await expect(page.getByRole('link', { name: 'Hammer' })).toHaveCount(0); // nothing was saved

  await go(page, '/import');
  await file.setInputFiles(
    csv(
      'good.csv',
      `${header}T-1,Hammer,Tools,pcs,350\nT-2,Wrench,Tools,pcs,420.50\nT-3,Saw,Tools,pcs,600\n`,
    ),
  );
  await page.getByRole('button', { name: 'Check file' }).click();
  await expect(page.getByText('All 3 rows are valid')).toBeVisible();
  await page.getByRole('button', { name: 'Import 3 rows' }).click();
  await expect(notice(page)).toHaveText('3 items imported.');

  await go(page, '/items');
  await expect(page.getByRole('link', { name: 'Hammer' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Wrench' })).toContainText('420.50');
});

test('customer group, customer, and a group price on an item', async ({ page }) => {
  await go(page, '/customers');
  await page.getByLabel('New group').fill('Wholesale');
  await page.getByLabel('Discount %').fill('5');
  await page.getByRole('button', { name: 'Add group' }).click();
  await expect(notice(page)).toHaveText('Group "Wholesale" added.');

  await page.getByRole('button', { name: 'New customer' }).click();
  const form = page.locator('form', { has: page.getByRole('heading', { name: 'New customer' }) });
  await form.getByLabel('Name', { exact: true }).fill('Abebe Trading');
  await form.getByLabel('Group').selectOption({ label: 'Wholesale' });
  await form.getByLabel('Credit limit (ETB)').fill('50000');
  await form.getByRole('button', { name: 'Add customer' }).click();
  await expect(notice(page)).toHaveText('Customer "Abebe Trading" added.');
  const row = page.getByRole('row').filter({ hasText: 'Abebe Trading' });
  await expect(row).toContainText('Wholesale');
  await expect(row).toContainText('50,000.00');

  await go(page, '/items');
  await page.getByRole('link', { name: 'Hammer' }).click();
  await page.getByRole('button', { name: 'Add group price' }).click();
  await page.getByLabel('Price (ETB)', { exact: true }).fill('330');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(notice(page)).toHaveText('Saved.');
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Group' })).toContainText('Wholesale');
  await expect(page.getByLabel('Price (ETB)', { exact: true })).toHaveValue('330.00');
});

test('vendor: add, deactivate, find again with "Show inactive"', async ({ page }) => {
  await go(page, '/vendors');
  await page.getByRole('button', { name: 'New vendor' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Merkato Supplies');
  await page.getByLabel('Phone').fill('0911000000');
  await page.getByRole('button', { name: 'Add vendor' }).click();
  await expect(notice(page)).toHaveText('Vendor "Merkato Supplies" added.');
  const row = () => page.getByRole('row').filter({ hasText: 'Merkato Supplies' });
  await expect(row()).toContainText('0911000000');

  await row().getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Active', { exact: true }).uncheck();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(notice(page)).toHaveText('Vendor "Merkato Supplies" saved.');
  await expect(row()).toHaveCount(0);
  await page.getByLabel('Show inactive').check();
  await expect(row()).toContainText('inactive');
});
