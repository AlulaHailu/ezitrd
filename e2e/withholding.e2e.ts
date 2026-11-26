// D-123 / D-114a screens on tenant 0: Settings -> Tax (rates, "we withhold from vendors", threshold), a customer
// that withholds, a credit sale with VAT and the customer's withholding receipt, a purchase with input VAT and our
// own withholding receipt, the payment page, the Tax summary, and the nav entry that exists only while tax is on.
// Numbers: sale 25,000 + VAT 15% 3,750 = 28,750; 3% withheld = 750 -> still owed 28,000.
//          purchase 30,000 + VAT 4,500 = 34,500; 3% withheld = 900 -> still owed 33,600.
//          VAT summary for this file's documents: output 3,750, input 4,500 -> input higher by 750.
import { expect, test, type Page } from '@playwright/test';
import { acceptDialogs, signIn, tenant, url } from './support/helpers';

test.describe.configure({ mode: 'serial' });

const go = (p: Page, path: string) => p.goto(url(tenant(0).subdomain, path));
const notice = (p: Page) => p.getByRole('status');
const csv = (name: string, text: string) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
const UUID_URL = /\/[0-9a-f-]{36}$/;
const card = (p: Page) => p.getByLabel('Withholding', { exact: true });

let page: Page;
let salePath = '';

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await acceptDialogs(page);
  await signIn(page, 0);
});

test.afterAll(async () => {
  // Leave tenant 0 as the other browser tests expect it: tax off.
  await go(page, '/settings');
  const off = page.getByRole('button', { name: 'Turn tax off' });
  if (await off.isVisible()) {
    await off.click();
    await expect(page.getByText('Tax turned off.')).toBeVisible();
  }
  await page.close();
});

test('setup: tax on gives the default rates (D-126), withholding settings; Tax summary appears in the menu', async () => {
  await go(page, '/dashboard');
  await expect(page.getByRole('link', { name: 'Tax summary' })).toHaveCount(0); // tax off (D-42)

  await go(page, '/settings');
  await page.getByRole('button', { name: 'Turn tax on' }).click();
  await expect(page.getByText('Tax turned on.')).toBeVisible();
  // Added now, or by an earlier file that turned tax on for tenant 0: never twice.
  await expect(page.getByRole('row', { name: /VAT 15%/ })).toHaveCount(1);
  await expect(page.getByRole('row', { name: /VAT 15%/ })).toContainText('15');
  await expect(page.getByRole('row', { name: /Withholding 3%/ })).toHaveCount(1);
  await page.getByLabel('We withhold tax from vendors (we are a withholding agent)').check();
  await page.getByLabel('Suggest a receipt when the amount before VAT is above (ETB)').fill('20000');
  await page.getByRole('button', { name: 'Save withholding settings' }).click();
  await expect(page.getByText('Withholding settings saved.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Suggest a receipt when the amount before VAT is above (ETB)')).toHaveValue('20000');
  await expect(page.getByRole('link', { name: 'Tax summary' })).toBeVisible();

  // An item, a vendor, opening stock.
  await go(page, '/items');
  await page.getByLabel('Add category').fill('WHT goods');
  await page.getByRole('button', { name: 'Add category' }).click();
  await expect(page.getByRole('heading', { name: 'Category: WHT goods' })).toBeVisible();
  await go(page, '/import');
  const file = page.getByLabel('CSV file (UTF-8, first row = column names)');
  await file.setInputFiles(
    csv('items.csv', 'sku,name,category,base_unit,default_price\nWT-GEN,Generator,WHT goods,pcs,25000\n'),
  );
  await page.getByRole('button', { name: 'Check file' }).click();
  await page.getByRole('button', { name: 'Import 1 row' }).click();
  await expect(notice(page)).toContainText('imported');
  await page.getByLabel('What to import').selectOption({ label: 'Vendors' });
  await file.setInputFiles(csv('vendors.csv', 'name\nAddis Generators PLC\n'));
  await page.getByRole('button', { name: 'Check file' }).click();
  await page.getByRole('button', { name: 'Import 1 row' }).click();
  await expect(notice(page)).toContainText('imported');

  await go(page, '/adjustments/new');
  await page.getByLabel('Store').selectOption({ label: 'Main store' });
  await page.getByLabel('Reason').selectOption('opening');
  await page.getByLabel('Item, line 1').selectOption({ label: 'WT-GEN — Generator' });
  await page.getByLabel('Quantity, line 1').fill('5');
  await page.getByLabel('Cost per unit, line 1').fill('18000');
  await page.getByRole('button', { name: 'Post adjustment' }).click();
  await expect(page).toHaveURL(UUID_URL);
});

test('customer that withholds tax', async () => {
  await go(page, '/customers');
  await page.getByRole('button', { name: 'New customer' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Ethio Agency PLC');
  await page.getByLabel('Credit limit (ETB)').fill('1000000');
  await page.getByLabel('Withholds tax from us').check();
  await page.getByRole('button', { name: 'Add customer' }).click();
  await expect(notice(page)).toHaveText('Customer "Ethio Agency PLC" added.');
});

test('credit sale with VAT; the customer withheld 3%: suggested, recorded, settles part of the sale', async () => {
  await go(page, '/sales/new');
  await page.getByLabel('Customer').selectOption({ label: 'Ethio Agency PLC' });
  await page.getByLabel('From store').selectOption({ label: 'Main store' });
  await page.getByLabel('Payment type').selectOption('credit');
  await page.getByLabel('Item, line 1').selectOption({ label: 'WT-GEN — Generator' });
  await page.getByLabel('Quantity, line 1').fill('1');
  await page.getByLabel('Tax, line 1').selectOption({ label: 'VAT 15% (15%)' });
  await page.getByRole('button', { name: 'Post sale' }).click();
  await expect(notice(page)).toContainText(/Sale SAL-\d+ posted\./);
  await expect(page).toHaveURL(UUID_URL);
  salePath = new URL(page.url()).pathname;
  await expect(page.getByRole('row', { name: /^Total/ })).toContainText('28,750.00');

  await expect(card(page)).toContainText('The customer probably withholds tax on this sale');
  await expect(card(page)).toContainText('ETB 25,000.00');
  await card(page).getByRole('button', { name: 'Record withholding receipt' }).click();
  await expect(card(page).getByLabel('Amount withheld (ETB)')).toHaveValue('750.00');
  await card(page).getByLabel('Receipt number').fill('WHR-0001');
  await card(page).getByRole('button', { name: 'Save receipt' }).click();
  await expect(card(page)).toContainText('Withholding receipt WHR-0001');
  await expect(page.getByRole('row', { name: /Still owed/ })).toContainText('28,000.00');
  await expect(page.getByText(/Withholding receipt WHR-0001 · ETB 750\.00/)).toBeVisible(); // payments list

  // The payment page shows the receipt, the rate and the base.
  await card(page).getByRole('link', { name: /^PAY-/ }).click();
  await expect(page.getByText('receipt WHR-0001')).toBeVisible();
  await expect(page.getByText('3% of ETB 25,000.00 before VAT')).toBeVisible();
});

test('purchase with input VAT; we withheld 3% from the vendor', async () => {
  await go(page, '/purchases/new');
  await page.getByRole('combobox', { name: /^Vendor/ }).selectOption({ label: 'Addis Generators PLC' });
  await page.getByLabel('Receiving store').selectOption({ label: 'Main store' });
  await page.getByLabel('Item, line 1').selectOption({ label: 'WT-GEN — Generator' });
  await page.getByLabel('Quantity, line 1').fill('1');
  await page.getByLabel('Unit price, line 1').fill('30000');
  await expect(page.getByLabel('Tax, line 1')).toHaveValue(''); // "Item's tax" (this item has none)
  await page.getByLabel('Tax, line 1').selectOption({ label: 'VAT 15% (15%)' });
  await page.getByRole('button', { name: 'Post purchase' }).click();
  await expect(notice(page)).toHaveText('Purchase posted. Stock is in.');
  await expect(page.getByRole('row', { name: /VAT 15% on 30,000\.00/ })).toContainText('4,500.00');
  await expect(page.getByRole('row', { name: /Owed to vendor/ })).toContainText('34,500.00');

  await expect(card(page)).toContainText('We probably withhold tax on this purchase');
  await card(page).getByRole('button', { name: 'Record withholding receipt' }).click();
  await expect(card(page).getByLabel('Amount withheld (ETB)')).toHaveValue('900.00');
  await card(page).getByLabel('Receipt number').fill('OUR-0001');
  await card(page).getByRole('button', { name: 'Save receipt' }).click();
  await expect(card(page)).toContainText('Withholding receipt OUR-0001');
  await expect(page.getByRole('row', { name: /Still owed/ })).toContainText('33,600.00');
});

test('Tax summary: VAT output minus input, withholding to claim and to pay over', async () => {
  await page.getByRole('link', { name: 'Tax summary' }).click();
  await expect(page.getByRole('heading', { name: 'Tax summary' })).toBeVisible();
  const vat = page.getByRole('table', { name: 'VAT' });
  await expect(vat.getByRole('row', { name: /^Output VAT/ })).toContainText('3,750.00');
  await expect(vat.getByRole('row', { name: /^Input VAT ETB/ })).toContainText('4,500.00');
  await expect(vat.getByRole('row', { name: /Input VAT is higher/ })).toContainText('750.00');
  const wht = page.getByRole('table', { name: 'Withholding totals' });
  await expect(wht.getByRole('row', { name: /to claim/ })).toContainText('750.00');
  await expect(wht.getByRole('row', { name: /to pay over/ })).toContainText('900.00');
  const receipts = page.getByRole('table', { name: 'Withholding receipts' });
  await expect(receipts.getByRole('row')).toHaveCount(3); // header + 2
  await expect(receipts).toContainText('WHR-0001');
  await expect(receipts).toContainText('Ethio Agency PLC');
  await expect(receipts).toContainText('OUR-0001');
  await page.screenshot({ path: 'test-results/tax-summary.png', fullPage: true });
});

test('return to the vendor carries the purchase VAT and reduces input VAT (D-125)', async () => {
  // Purchase 2 x 1,000 + VAT 15% = 2,300; return 1: credit 1,000 + VAT 150 = 1,150.
  await go(page, '/purchases/new');
  await page.getByRole('combobox', { name: /^Vendor/ }).selectOption({ label: 'Addis Generators PLC' });
  await page.getByLabel('Receiving store').selectOption({ label: 'Main store' });
  await page.getByLabel('Item, line 1').selectOption({ label: 'WT-GEN — Generator' });
  await page.getByLabel('Quantity, line 1').fill('2');
  await page.getByLabel('Unit price, line 1').fill('1000');
  await page.getByLabel('Tax, line 1').selectOption({ label: 'VAT 15% (15%)' });
  await page.getByRole('button', { name: 'Post purchase' }).click();
  await expect(notice(page)).toHaveText('Purchase posted. Stock is in.');
  await expect(page.getByRole('row', { name: /Owed to vendor/ })).toContainText('2,300.00');

  await page.getByRole('link', { name: 'Return goods' }).click();
  await expect(page.getByLabel('Item, line 1')).toHaveValue(/.+/);
  await page.getByLabel('Quantity, line 1').fill('1');
  await page.getByRole('button', { name: 'Post return' }).click();
  await expect(notice(page)).toHaveText('Return posted. The stock is out and the vendor balance is reduced.');
  const credit = page.getByRole('table', { name: 'Credit with VAT' });
  await expect(credit.getByRole('row', { name: /^Goods credit/ })).toContainText('1,000.00');
  await expect(credit.getByRole('row', { name: /VAT 15% on 1,000\.00 \(as on the purchase\)/ })).toContainText(
    '150.00',
  );
  await expect(credit.getByRole('row', { name: /Credit from vendor/ })).toContainText('1,150.00');

  // Input VAT = 4,500 + 300 - 150 = 4,650; output 3,750 -> input higher by 900.
  await page.getByRole('link', { name: 'Tax summary' }).click();
  const vat = page.getByRole('table', { name: 'VAT' });
  await expect(vat.getByRole('row', { name: /less VAT on returns to vendors/ })).toContainText('150.00');
  await expect(vat.getByRole('row', { name: /^Input VAT ETB/ })).toContainText('4,650.00');
  await expect(vat.getByRole('row', { name: /Input VAT is higher/ })).toContainText('900.00');
});

test('tax off: no withholding card, no Tax summary entry', async () => {
  await go(page, '/settings');
  await page.getByRole('button', { name: 'Turn tax off' }).click();
  await expect(page.getByText('Tax turned off.')).toBeVisible();
  await go(page, salePath);
  await expect(page.getByRole('row', { name: /Still owed/ })).toContainText('28,000.00');
  await expect(card(page)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Tax summary' })).toHaveCount(0);
});
