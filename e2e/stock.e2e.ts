// Phase 3 screens, one business story on tenant 0: a USD purchase order, goods received from it in part with
// freight shared by value and a payment, the order closed short, a transfer dispatched and received, a stock
// count adjustment, a refused adjustment that would make stock negative, a return to the vendor, the stock page
// with valuation, Settings -> Stock, and tenant B refused a tenant A purchase URL.
// Expected landed costs (rate 100): OLED 6 x 8.50 = 5,100 ETB + 204 freight -> 884.0000 each;
// charger 20 x 1.20 = 2,400 ETB + 96 freight -> 124.8000 each (300 freight shared 5,100 : 2,400).
import { expect, test, type Page } from '@playwright/test';
import { acceptDialogs, signIn, tenant, url } from './support/helpers';

test.describe.configure({ mode: 'serial' });

const go = (p: Page, path: string, i: 0 | 1 = 0) => p.goto(url(tenant(i).subdomain, path));
const notice = (p: Page) => p.getByRole('status');
const csv = (name: string, text: string) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
const row = (p: Page, text: string) => p.getByRole('row').filter({ hasText: text });

let purchasePath = '';
let returnPath = '';
// One signed-in page for the whole story: signing in before every step would trip the login rate limit.
let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await acceptDialogs(page);
  await signIn(page, 0);
});

test.afterAll(async () => {
  await page.close();
});

test('setup: category, items, vendor, second store', async () => {
  await go(page, '/items');
  await page.getByLabel('Add category').fill('Phase3 goods');
  await page.getByRole('button', { name: 'Add category' }).click();
  await expect(page.getByRole('heading', { name: 'Category: Phase3 goods' })).toBeVisible();

  await go(page, '/import');
  const file = page.getByLabel('CSV file (UTF-8, first row = column names)');
  await file.setInputFiles(
    csv(
      'items.csv',
      'sku,name,category,base_unit\nP3-OLED,OLED screen,Phase3 goods,pcs\nP3-CHG,Charger 20 W,Phase3 goods,pcs\n',
    ),
  );
  await page.getByRole('button', { name: 'Check file' }).click();
  await page.getByRole('button', { name: 'Import 2 rows' }).click();
  await expect(notice(page)).toHaveText('2 items imported.');

  await page.getByLabel('What to import').selectOption({ label: 'Vendors' });
  await file.setInputFiles(csv('vendors.csv', 'name,currency\nShenzhen Parts Ltd,USD\n'));
  await page.getByRole('button', { name: 'Check file' }).click();
  await page.getByRole('button', { name: 'Import 1 row' }).click();
  await expect(notice(page)).toContainText('imported');

  await go(page, '/stores');
  await page.getByRole('button', { name: 'New store' }).click();
  const storeForm = page.locator('form', { has: page.getByRole('heading', { name: 'New store' }) });
  await storeForm.getByLabel('Code').fill('MKT');
  await storeForm.getByLabel('Name').fill('Merkato shop');
  await storeForm.getByRole('button', { name: 'Add store' }).click();
  await expect(notice(page)).toHaveText('Store "Merkato shop" added.');
});

test('purchase order -> partial receipt with freight and payment -> close short', async () => {
  await go(page, '/purchase-orders/new');
  await page.getByLabel('Vendor').selectOption({ label: 'Shenzhen Parts Ltd' });
  await expect(page.getByLabel('Currency')).toHaveValue('USD'); // from the vendor
  await page.getByLabel('Exchange rate to ETB').fill('100');
  await page.getByLabel('Deliver to store').selectOption({ label: 'Main store' });
  await page.getByLabel('Item, line 1').selectOption({ label: 'P3-OLED — OLED screen' });
  await page.getByLabel('Quantity, line 1').fill('10');
  await page.getByLabel('Unit price, line 1').fill('8.50');
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByLabel('Item, line 2').selectOption({ label: 'P3-CHG — Charger 20 W' });
  await page.getByLabel('Quantity, line 2').fill('20');
  await page.getByLabel('Unit price, line 2').fill('1.20');
  await page.getByRole('button', { name: 'Save and mark as sent' }).click();
  await expect(notice(page)).toHaveText('Order marked as sent.');
  await expect(page.getByText('Sent', { exact: true })).toBeVisible();

  // Receive part of it: 6 of 10 screens, all 20 chargers.
  await page.getByRole('link', { name: 'Receive goods' }).click();
  await expect(page.getByText(/Receiving goods from order/)).toBeVisible();
  await expect(page.getByLabel('Quantity, line 1')).toHaveValue('10'); // prefilled without extra zeros (trimDec)
  await page.getByLabel('Receiving store').selectOption({ label: 'Main store' });
  await page.getByLabel('Quantity, line 1').fill('6');
  await page.getByLabel('Vendor invoice no.').fill('INV-77');
  await page.getByRole('button', { name: 'Add cost' }).click();
  await page.getByLabel('Amount (ETB)').fill('300');
  await expect(page.getByText('ETB 7,800.00')).toBeVisible(); // preview: 7,500 goods + 300 freight
  await page.getByLabel('Paid now (ETB, optional)').fill('500');
  await page.getByRole('button', { name: 'Post purchase' }).click();
  await expect(notice(page)).toHaveText('Purchase posted. Stock is in.');
  await expect(row(page, 'P3-OLED')).toContainText('884.0000');
  await expect(row(page, 'P3-CHG')).toContainText('124.8000');
  await expect(page.getByText('Partly paid')).toBeVisible();
  purchasePath = new URL(page.url()).pathname;

  // The order is now partly received; close it short.
  await page.getByRole('link', { name: /^PO-/ }).click();
  await expect(page.getByText('Partly received', { exact: true })).toBeVisible();
  await expect(row(page, 'P3-OLED')).toContainText('4.000'); // still open
  await page.getByRole('button', { name: 'Close short' }).click();
  await expect(notice(page)).toHaveText('Order closed.');
  await expect(page.getByText('Closed', { exact: true })).toBeVisible();
});

test('transfer: dispatch, then receive in the other store', async () => {
  await go(page, '/transfers/new');
  await page.getByLabel('From store').selectOption({ label: 'Main store' });
  await page.getByLabel('To store').selectOption({ label: 'Merkato shop' });
  await page.getByLabel('Item, line 1').selectOption({ label: 'P3-OLED — OLED screen' });
  await expect(page.getByRole('row').filter({ has: page.getByLabel('Item, line 1') })).toContainText('6.000'); // on hand in the source store
  await page.getByLabel('Quantity, line 1').fill('2');
  await page.getByRole('button', { name: 'Dispatch' }).click();
  await expect(notice(page)).toHaveText('Dispatched. The goods are in transit.');
  await expect(page.getByText('In transit', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Receive in Merkato shop' }).click();
  await expect(notice(page)).toHaveText('Received in Merkato shop.');
  await expect(page.getByText('Received', { exact: true })).toBeVisible();
});

test('adjustment: count -1 posts; a decrease below zero is refused and stays a draft', async () => {
  await go(page, '/adjustments/new');
  await page.getByLabel('Store').selectOption({ label: 'Main store' });
  await page.getByLabel('Item, line 1').selectOption({ label: 'P3-OLED — OLED screen' });
  await page.getByLabel('Quantity, line 1').fill('-1');
  await expect(page.getByLabel('Batch, line 1')).toBeVisible(); // decreases may pick a batch
  await page.getByRole('button', { name: 'Post adjustment' }).click();
  await expect(notice(page)).toHaveText('Adjustment posted. Stock is updated.');

  await go(page, '/adjustments/new');
  await page.getByLabel('Store').selectOption({ label: 'Main store' });
  await page.getByLabel('Item, line 1').selectOption({ label: 'P3-CHG — Charger 20 W' });
  await page.getByLabel('Quantity, line 1').fill('-1000');
  await page.getByRole('button', { name: 'Post adjustment' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible();
  await expect(page).toHaveURL(/\/adjustments\/[0-9a-f-]{36}$/); // the draft was saved
  await expect(page.getByText('Draft', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Discard draft' }).click();
  await expect(notice(page)).toHaveText('Draft discarded.');
});

test('return 5 chargers to the vendor from the purchase', async () => {
  await go(page, purchasePath);
  await page.getByRole('link', { name: 'Return goods' }).click();
  await expect(page.getByLabel('Item, line 2')).toBeVisible();
  await page
    .getByRole('row')
    .filter({ has: page.getByLabel('Item, line 1') })
    .getByRole('button', { name: 'Remove' })
    .click();
  await expect(page.getByLabel('Item, line 1')).toHaveValue(/.+/);
  await page.getByLabel('Quantity, line 1').fill('5');
  await page.getByRole('button', { name: 'Post return' }).click();
  await expect(notice(page)).toHaveText('Return posted. The stock is out and the vendor balance is reduced.');
  await expect(row(page, 'P3-CHG')).toContainText('5.000');
  returnPath = new URL(page.url()).pathname;
});

test('stock page: quantities per store, batches, movements and valuation', async () => {
  await go(page, '/stock');
  await expect(page.getByRole('heading', { name: 'Stock value (cost, ETB)' })).toBeVisible();
  await page.getByLabel('Search stock').fill('P3-');
  await page.getByRole('button', { name: 'Search' }).click();
  // Main: 6 received - 2 transferred - 1 counted = 3 screens; 20 - 5 returned = 15 chargers. Merkato: 2.
  await expect(row(page, 'P3-OLED').filter({ hasText: 'Main store' })).toContainText('3.000');
  await expect(row(page, 'P3-CHG').filter({ hasText: 'Main store' })).toContainText('15.000');
  const merkato = row(page, 'P3-OLED').filter({ hasText: 'Merkato shop' });
  await expect(merkato).toContainText('2.000');
  await merkato.getByRole('button').click();
  await expect(page.getByRole('heading', { name: /Open batches/ })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Transfer in', exact: true })).toBeVisible();
});

test('cancel a posted return (reason required); a paid purchase cannot be cancelled', async () => {
  await go(page, returnPath);
  await page.getByRole('button', { name: 'Cancel return' }).click();
  const confirm = page.getByRole('button', { name: 'Confirm cancel' });
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Reason (required)').fill('Vendor refused the goods');
  await confirm.click();
  await expect(page.getByRole('note')).toContainText('Vendor refused the goods');
  await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel return' })).toHaveCount(0);

  // the 5 chargers are back in Main store: 15 + 5
  await go(page, '/stock');
  await page.getByLabel('Search stock').fill('P3-CHG');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(row(page, 'P3-CHG').filter({ hasText: 'Main store' })).toContainText('20.000');

  // the purchase was paid at posting: refused with a clear message, still posted
  await go(page, purchasePath);
  await page.getByRole('button', { name: 'Cancel purchase' }).click();
  await page.getByLabel('Reason (required)').fill('Test');
  await page.getByRole('button', { name: 'Confirm cancel' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Void the payment first' })).toBeVisible();
  await expect(page.getByText('Posted', { exact: true })).toBeVisible();
});

test('settings: stock backdating window', async () => {
  await go(page, '/settings');
  const form = page.locator('form', { has: page.getByRole('heading', { name: 'Stock', exact: true }) });
  await form.getByLabel('Documents may be dated up to this many days back').fill('30');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('status')).toHaveText('Stock settings saved.');
});

test('tenant B cannot open a tenant A purchase', async ({ browser }) => {
  const b = await browser.newPage();
  await signIn(b, 1);
  await go(b, purchasePath, 1);
  await expect(b.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible();
  await expect(b.getByText('P3-OLED')).toHaveCount(0);
  await b.close();
});
