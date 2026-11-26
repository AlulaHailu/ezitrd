// Phase 4 screens, one business story on tenant 0: opening stock, a cash sale (paid in full), a credit sale over
// the customer's credit limit (warning, then "Post anyway"), the printable invoice, a customer return, a payment
// allocated oldest-first with the rest on account, voiding it, receivables aging and the statement,
// Settings -> Sales, and tenant B refused a tenant A sale URL.
// Prices: P4-TAB 1,000.00 (default price, no group). Credit sale 3 x 1,000 = 3,000 > limit 1,000.
import { expect, test, type Page } from '@playwright/test';
import { acceptDialogs, signIn, tenant, url } from './support/helpers';

test.describe.configure({ mode: 'serial' });

const go = (p: Page, path: string, i: 0 | 1 = 0) => p.goto(url(tenant(i).subdomain, path));
const notice = (p: Page) => p.getByRole('status');
const csv = (name: string, text: string) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
const UUID_URL = /\/[0-9a-f-]{36}$/;

let page: Page;
let creditSalePath = '';

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await acceptDialogs(page);
  await signIn(page, 0);
});

test.afterAll(async () => {
  await page.close();
});

test('setup: items with prices, customers, opening stock', async () => {
  await go(page, '/items');
  await page.getByLabel('Add category').fill('Phase4 goods');
  await page.getByRole('button', { name: 'Add category' }).click();
  await expect(page.getByRole('heading', { name: 'Category: Phase4 goods' })).toBeVisible();

  await go(page, '/import');
  const file = page.getByLabel('CSV file (UTF-8, first row = column names)');
  await file.setInputFiles(
    csv(
      'items.csv',
      'sku,name,category,base_unit,default_price\nP4-TAB,Tablet 10 in,Phase4 goods,pcs,1000\nP4-CASE,Tablet case,Phase4 goods,pcs,50\n',
    ),
  );
  await page.getByRole('button', { name: 'Check file' }).click();
  await page.getByRole('button', { name: 'Import 2 rows' }).click();
  await expect(notice(page)).toHaveText('2 items imported.');

  await page.getByLabel('What to import').selectOption({ label: 'Customers' });
  await file.setInputFiles(
    csv('customers.csv', 'name,credit_limit,payment_terms_days\nAbebe Traders,1000,30\nCash buyer,0,0\n'),
  );
  await page.getByRole('button', { name: 'Check file' }).click();
  await page.getByRole('button', { name: 'Import 2 rows' }).click();
  await expect(notice(page)).toContainText('imported');

  await go(page, '/adjustments/new');
  await page.getByLabel('Store').selectOption({ label: 'Main store' });
  await page.getByLabel('Reason').selectOption('opening');
  await page.getByLabel('Item, line 1').selectOption({ label: 'P4-TAB — Tablet 10 in' });
  await page.getByLabel('Quantity, line 1').fill('20');
  await page.getByLabel('Cost per unit, line 1').fill('700');
  await page.getByRole('button', { name: 'Post adjustment' }).click();
  await expect(page).toHaveURL(UUID_URL);
  await expect(page.getByText('Posted', { exact: true })).toBeVisible();
});

test('cash sale: price from the item, paid in full on posting', async () => {
  await go(page, '/sales/new');
  await page.getByLabel('Customer').selectOption({ label: 'Cash buyer' });
  await page.getByLabel('From store').selectOption({ label: 'Main store' });
  await page.getByLabel('Item, line 1').selectOption({ label: 'P4-TAB — Tablet 10 in' });
  await expect(page.getByLabel('Price, line 1')).toHaveValue('1000.00');
  await expect(page.getByRole('columnheader', { name: 'Tax' })).toHaveCount(0); // tax is off (D-42)
  await page.getByLabel('Quantity, line 1').fill('2');
  await expect(page.getByText('ETB 2,000.00')).toBeVisible();
  await page.getByRole('button', { name: 'Post sale' }).click();
  await expect(notice(page)).toContainText(/Sale SAL-\d+ posted\./);
  await expect(page).toHaveURL(UUID_URL);
  await expect(page.getByText('Paid', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('row', { name: /Still owed/ })).toContainText('0.00');
  // Admin sees cost and margin (reports.cost_margin): 2 x 700 = 1,400 cost, 600 margin.
  await expect(page.getByRole('row', { name: /Cost of goods/ })).toContainText('1,400.00');
  await expect(page.getByRole('row', { name: /Margin/ })).toContainText('600.00');
});

test('credit sale over the credit limit: warning, then post anyway', async () => {
  await go(page, '/sales/new');
  await page.getByLabel('Customer').selectOption({ label: 'Abebe Traders' });
  await page.getByLabel('From store').selectOption({ label: 'Main store' });
  await page.getByLabel('Payment type').selectOption('credit');
  await page.getByLabel('Item, line 1').selectOption({ label: 'P4-TAB — Tablet 10 in' });
  await page.getByLabel('Quantity, line 1').fill('3');
  await page.getByRole('button', { name: 'Post sale' }).click();
  const dialog = page.getByRole('dialog', { name: 'Credit limit' });
  await expect(dialog).toContainText('Credit limit ETB 1,000.00');
  await expect(dialog).toContainText('this sale adds ETB 3,000.00');
  await dialog.getByRole('button', { name: 'Post anyway' }).click();
  await expect(notice(page)).toContainText(/Sale SAL-\d+ posted\./);
  await expect(page).toHaveURL(UUID_URL);
  creditSalePath = new URL(page.url()).pathname;
  await expect(page.getByText('Credit sale')).toBeVisible();
  await expect(page.getByRole('row', { name: /Still owed/ })).toContainText('3,000.00');
});

test('printable invoice', async () => {
  await go(page, creditSalePath);
  await page.getByRole('link', { name: 'Print invoice' }).click();
  await expect(page.getByRole('heading', { name: /Invoice SAL-\d+/ })).toBeVisible();
  await expect(page.getByText(/Layout not verified/)).toBeVisible();
  await expect(page.getByRole('row', { name: /Total \(ETB\)/ })).toContainText('3,000.00');
});

test('customer return: credit settles the sale first, stock comes back', async () => {
  await go(page, creditSalePath);
  await page.getByRole('link', { name: 'Return goods' }).click();
  await page.getByLabel('Quantity returned, P4-TAB').fill('1');
  await page.getByRole('button', { name: 'Post return' }).click();
  await expect(notice(page)).toContainText(
    /Return SRT-\d+ posted\. The customer is credited ETB 1,000\.00\./,
  );
  await expect(page.getByText(/settled on the sale ETB 1,000\.00/)).toBeVisible();
  await go(page, creditSalePath);
  await expect(page.getByRole('row', { name: /Still owed/ })).toContainText('2,000.00');
});

test('payment: oldest first, rest on account; void puts the debt back', async () => {
  await go(page, creditSalePath);
  await page.getByRole('link', { name: 'Record payment' }).click();
  await expect(page.getByRole('combobox', { name: /^Customer/ })).toHaveValue(/.+/);
  await page.getByLabel('Amount (ETB)').fill('2500');
  await page.getByLabel('Method').selectOption('bank_transfer');
  const payNow = page.getByLabel(/^Pay now, SAL-/);
  await expect(payNow).toHaveValue('2000.00');
  await expect(page.getByText(/stays on account ETB/)).toContainText('500.00');
  await page.getByRole('button', { name: 'Record payment' }).click();
  await expect(notice(page)).toContainText(/Payment PAY-\d+ recorded\./);
  await expect(page.getByText(/On account \(not allocated\): ETB/)).toContainText('500.00');

  await go(page, creditSalePath);
  await expect(page.getByRole('row', { name: /Still owed/ })).toContainText('0.00');
  await page.getByRole('link', { name: /^PAY-/ }).last().click();
  await page.getByRole('button', { name: 'Void payment' }).click();
  await page.getByLabel('Reason (required)').fill('Cheque bounced');
  await page.getByRole('button', { name: 'Confirm cancel' }).click();
  await expect(page.getByText(/Voided .*Cheque bounced/)).toBeVisible();
  await go(page, creditSalePath);
  await expect(page.getByRole('row', { name: /Still owed/ })).toContainText('2,000.00');
});

test('receivables aging and the statement agree', async () => {
  await go(page, '/receivables');
  const row = page.getByRole('row').filter({ hasText: 'Abebe Traders' });
  await expect(row).toContainText('2,000.00');
  await row.getByRole('link', { name: 'Abebe Traders' }).click();
  await expect(page.getByRole('heading', { name: 'Statement: Abebe Traders' })).toBeVisible();
  await expect(page.getByRole('row', { name: /Closing balance/ })).toContainText('2,000.00');
  await expect(page.getByRole('row', { name: /Return SRT-/ })).toContainText('-1,000.00');
});

test('Settings -> Sales: credit-limit mode', async () => {
  await go(page, '/settings');
  const form = page.locator('form', { has: page.getByRole('heading', { name: 'Sales', exact: true }) });
  await form.getByLabel(/^Block/).check();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('status')).toHaveText('Sales settings saved.');
  await page.reload();
  await expect(form.getByLabel(/^Block/)).toBeChecked();
  await form.getByLabel(/^Warn/).check();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('status')).toHaveText('Sales settings saved.');
});

test('tenant B cannot open a tenant A sale', async ({ browser }) => {
  const b = await browser.newPage();
  await signIn(b, 1);
  await go(b, creditSalePath, 1);
  await expect(b.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible();
  await expect(b.getByText('Abebe Traders')).toHaveCount(0);
  await b.close();
});
