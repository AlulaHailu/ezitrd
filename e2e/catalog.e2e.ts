// Phase 1 sign-in and tenant isolation, and the Phase 2 acceptance example in the browser:
// Electronics > Mobile > Screen with inherited attributes, an item, moving it between categories (D-86),
// and tax fields that exist only while tax is on (D-42).
import { expect, test, type Page } from '@playwright/test';
import { acceptDialogs, signIn, tenant, url } from './support/helpers';

test.describe.configure({ mode: 'serial' });

const alpha = () => tenant(0).subdomain;
const beta = () => tenant(1).subdomain;
let itemPath = '';

const treeButton = (page: Page, name: string) =>
  page.locator('.tree').getByRole('button', { name: new RegExp(`^${name}\\b`) });

async function addCategory(page: Page, name: string) {
  await page.getByLabel('Add category').fill(name);
  await page.getByRole('button', { name: 'Add category' }).click();
  await expect(page.getByRole('heading', { name: `Category: ${name}` })).toBeVisible();
}

async function addAttribute(
  page: Page,
  name: string,
  type: string,
  opts: { choices?: string; required?: boolean } = {},
) {
  const form = page.locator('form', { has: page.getByRole('heading', { name: 'Add attribute' }) });
  await form.getByLabel('Name').fill(name);
  await form.getByLabel('Type').selectOption({ label: type });
  if (opts.choices) await form.getByLabel('Choices (one per line)').fill(opts.choices);
  if (opts.required) await form.getByLabel('Required').check();
  await form.getByRole('button', { name: 'Add attribute' }).click();
  await expect(page.getByRole('status')).toContainText(`Attribute "${name}" added.`);
}

test('signed in on one tenant is not signed in on another', async ({ page }) => {
  await signIn(page, 0);
  await expect(page.locator('.nav')).toContainText('Items');
  await page.goto(url(beta(), '/dashboard'));
  await expect(page).toHaveURL(/\/login/);
});

test('category tree with inherited attributes shows "Defined in"', async ({ page }) => {
  await signIn(page, 0);
  await page.goto(url(alpha(), '/items'));
  await addCategory(page, 'Electronics');
  await addAttribute(page, 'Brand', 'Text');
  await addCategory(page, 'Mobile'); // "Inside Electronics" is ticked by default
  await addCategory(page, 'Screen');
  await expect(page.getByRole('heading', { name: 'Electronics › Mobile › Screen' })).toBeVisible();
  await addAttribute(page, 'Screen type', 'List', { choices: 'OLED\nLCD' });
  await addAttribute(page, 'Model', 'Text', { required: true });

  const rows = page
    .locator('table', { has: page.getByRole('columnheader', { name: 'Defined in' }) })
    .locator('tbody tr');
  await expect(rows.filter({ hasText: 'Brand' })).toContainText('Electronics');
  await expect(rows.filter({ hasText: 'Brand' })).toContainText('inherited');
  await expect(rows.filter({ hasText: 'Model' })).toContainText('Screen');
  await expect(treeButton(page, 'Screen')).toBeVisible();
});

test('item in Screen keeps hidden values when moved away and back (D-86)', async ({ page }) => {
  await signIn(page, 0);
  await page.goto(url(alpha(), '/items'));
  await treeButton(page, 'Screen').click();
  await page.getByRole('link', { name: 'New item' }).click();

  await page.getByLabel('SKU').fill('SCR-OLED-1');
  await page.getByLabel('Name', { exact: true }).fill('OLED screen 6.1');
  await page.getByLabel('Default sale price (ETB)').fill('2100.50');
  await page.getByLabel('Brand').fill('Generic');
  await page.getByLabel('Screen type').selectOption('OLED');
  await page.getByLabel('Model').fill('X-100');
  await page.getByRole('button', { name: 'Create item' }).click();
  await expect(page).toHaveURL(/\/items\/[0-9a-f-]{36}$/);
  itemPath = new URL(page.url()).pathname;
  await expect(page.getByRole('heading', { name: 'OLED screen 6.1' })).toBeVisible();

  // Move to Mobile: Screen's attributes disappear, Brand (from Electronics) stays.
  await page.getByLabel('Category').selectOption({ label: '— Mobile' });
  await expect(page.getByLabel('Model')).toHaveCount(0);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved.');
  await page.reload();
  await expect(page.getByLabel('Model')).toHaveCount(0);
  await expect(page.getByLabel('Brand')).toHaveValue('Generic');

  // Move back: the old values come back.
  await page.getByLabel('Category').selectOption({ label: '— — Screen' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved.');
  await page.reload();
  await expect(page.getByLabel('Model')).toHaveValue('X-100');
  await expect(page.getByLabel('Screen type')).toHaveValue('OLED');
});

test("another tenant cannot open this tenant's item", async ({ page }) => {
  expect(itemPath).not.toBe('');
  await signIn(page, 1);
  await page.goto(url(beta(), itemPath));
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible();
  await expect(page.getByLabel('SKU')).toHaveCount(0);
});

test('tax fields appear only while tax is on', async ({ page }) => {
  await acceptDialogs(page);
  await signIn(page, 0);
  await page.goto(url(alpha(), itemPath));
  await expect(page.getByLabel('SKU')).toHaveValue('SCR-OLED-1');
  await expect(page.getByLabel('Tax rate')).toHaveCount(0);

  await page.goto(url(alpha(), '/settings'));
  await page.getByRole('button', { name: 'Turn tax on' }).click();
  // First time tax is on for tenant 0 (this file runs before withholding.e2e.ts): the D-126 defaults are added.
  await expect(page.getByRole('status')).toContainText(
    'Tax turned on. Default rates added: VAT 15%, Withholding 3%.',
  );
  await expect(page.getByRole('row', { name: /VAT 15%/ })).toBeVisible();
  await page.getByLabel('Name', { exact: true }).last().fill('Test rate');
  await page.getByLabel('Rate %').fill('10');
  await page.getByRole('button', { name: 'Add rate' }).click();
  await expect(page.getByText('Rate "Test rate" added.')).toBeVisible();

  await page.goto(url(alpha(), itemPath));
  await expect(page.getByLabel('Tax rate')).toBeVisible();

  await page.goto(url(alpha(), '/settings'));
  await page.getByRole('button', { name: 'Turn tax off' }).click();
  await expect(page.getByText('Tax turned off.')).toBeVisible();
  await page.goto(url(alpha(), itemPath));
  await expect(page.getByLabel('SKU')).toHaveValue('SCR-OLED-1');
  await expect(page.getByLabel('Tax rate')).toHaveCount(0);
});
