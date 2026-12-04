// D-155 phones: on a 390 px screen the menu is behind ☰ (the page starts at the top), opens as a panel, keeps focus
// inside, closes on Escape / a tap outside / a page change / a wide screen; the language switch and Sign out live
// inside the panel. On a computer nothing changes. Screenshots in test-results/phone/.
import { expect, test, type Page } from '@playwright/test';
import { acceptDialogs, signIn, url } from './support/helpers';
import {
  COMPUTER,
  PHONE,
  TABLET,
  TABLET_WIDE,
  narrowNumbers,
  pageWidth,
  shotName,
  tooSmall,
  wideText,
} from './support/phone';

test.describe.configure({ mode: 'serial' });

const shots = 'test-results/phone';

let page: Page;
const errors: string[] = [];

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: PHONE, isMobile: true, hasTouch: true });
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, 0);
});
test.afterAll(async () => {
  expect(errors).toEqual([]);
  await page.close();
});

const menuButton = () => page.getByRole('button', { name: 'Open menu' });
const salesLink = () => page.getByRole('link', { name: 'Sales', exact: true });

test('phone: the page starts at the top, the menu is behind ☰', async () => {
  await page.goto(url('/sales'));
  await expect(page.getByRole('heading', { name: 'Sales', exact: true })).toBeVisible();
  const top = await page.getByRole('heading', { name: 'Sales', exact: true }).boundingBox();
  expect(top!.y).toBeLessThan(200);
  await expect(salesLink()).toBeHidden();
  await expect(page.getByRole('link', { name: /reminders/i })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeHidden();
  await page.screenshot({ path: `${shots}/sales-menu-closed.png` });
});

test('phone: ☰ opens the menu with focus inside; Escape closes it and focus returns to ☰', async () => {
  await menuButton().click();
  await expect(salesLink()).toBeVisible();
  await expect(menuButton()).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#side-menu :focus')).toHaveCount(1);
  await expect(page.locator('#side-menu').getByRole('button', { name: 'Sign out' })).toBeVisible();
  await page.screenshot({ path: `${shots}/menu-open.png` });
  await page.keyboard.press('Escape');
  await expect(salesLink()).toBeHidden();
  await expect(menuButton()).toBeFocused();
});

test('phone: a tap outside closes the menu; choosing a page goes there with the menu closed', async () => {
  await menuButton().click();
  await expect(salesLink()).toBeVisible();
  await page.mouse.click(PHONE.width - 10, 400); // the dimmed strip right of the panel
  await expect(salesLink()).toBeHidden();
  await menuButton().click();
  await page.getByRole('link', { name: 'Customers', exact: true }).click();
  await expect(page).toHaveURL(/\/customers$/);
  await expect(page.getByRole('link', { name: 'Customers', exact: true })).toBeHidden();
});

test('a wide screen closes the phone menu and shows the normal menu and header', async () => {
  await menuButton().click();
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(page.locator('.side-backdrop')).toHaveCount(0);
  await expect(menuButton()).toBeHidden();
  await expect(salesLink()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(1);
  await page.setViewportSize(PHONE);
});

// D-155 step 2: lists as cards. Every page of the menu fits the phone's width (no sideways scrolling); a list row is
// a card whose cells carry their column names; printing keeps the table.
const MENU_PAGES = [
  '/dashboard',
  '/reports',
  '/sales',
  '/sales-returns',
  '/customers',
  '/purchase-orders',
  '/purchases',
  '/purchase-returns',
  '/vendors',
  '/stock',
  '/items',
  '/transfers',
  '/adjustments',
  '/payments',
  '/receivables',
  '/payables',
  '/tax-summary',
  '/stores',
  '/import',
  '/users',
  '/settings',
];

test('phone: no page of the menu scrolls sideways; every list table is shown as cards', async () => {
  for (const path of MENU_PAGES) {
    await page.goto(url(path));
    await page.waitForLoadState('networkidle');
    await wideText(page);
    const m = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
      // list tables (with a header row) that did not become cards
      notCards: [...document.querySelectorAll('main table.tbl')].filter(
        (t) =>
          (t as HTMLTableElement).tHead &&
          !t.hasAttribute('data-cards') &&
          !t.hasAttribute('data-keep-table'),
      ).length,
    }));
    expect({ path, ...m }).toEqual({ path, scroll: m.client, client: m.client, notCards: 0 });
  }
  await page.goto(url('/sales'));
  await expect(page.locator('main table.tbl').first()).toHaveAttribute('data-cards', '');
  await page.screenshot({ path: `${shots}/sales-list.png` });
});

test('phone: a list row is a card, each value beside its column name; printing keeps the table', async () => {
  await page.goto(url('/users'));
  const table = page.locator('main table.tbl').first();
  await expect(table).toHaveAttribute('data-cards', '');
  await expect(table.locator('thead')).toBeHidden();
  const emailCell = table.locator('tbody tr').first().locator('td').nth(1);
  await expect(emailCell).toHaveAttribute('data-label', 'Email');
  const shown = await emailCell.evaluate((td) => getComputedStyle(td, '::before').content);
  expect(shown).toBe('"Email"');
  await page.screenshot({ path: `${shots}/users-cards.png` });

  await page.emulateMedia({ media: 'print' });
  await expect(table.locator('thead')).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
});

test('a computer shows the same lists as tables', async () => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(url('/users'));
  await expect(page.locator('main table.tbl thead').first()).toBeVisible();
  await page.setViewportSize(PHONE);
});

// D-155 step 3: entry forms on a phone. The setup itself goes through the forms at phone size (category, import,
// opening stock). A document line is a card: the item across the card, the number fields side by side in one row
// with their names above them, "Available: n" under the quantity. Form fields outside tables take the full width.
const box = async (label: string) => (await page.getByLabel(label).boundingBox())!;

test('phone: setup through the forms (category, import, opening stock)', async () => {
  await page.goto(url('/items'));
  await page.getByLabel('Add category').fill('Phone goods');
  await page.getByRole('button', { name: 'Add category' }).click();
  await expect(page.getByRole('heading', { name: 'Category: Phone goods' })).toBeVisible();

  await acceptDialogs(page);
  await page.goto(url('/import'));
  await page.getByLabel('CSV file (UTF-8, first row = column names)').setInputFiles({
    name: 'items.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'sku,name,category,base_unit,default_price\nPH-1,Phone test item,Phone goods,pcs,250\nPH-2,Phone test case,Phone goods,pcs,40\n',
    ),
  });
  await page.getByRole('button', { name: 'Check file' }).click();
  await page.getByRole('button', { name: 'Import 2 rows' }).click();
  await expect(page.getByRole('status')).toHaveText('2 items imported.');

  await page.goto(url('/adjustments/new'));
  await page.getByLabel('Store').selectOption({ label: 'Main store' });
  await page.getByLabel('Reason').selectOption('opening');
  await page.getByLabel('Item, line 1').selectOption({ label: 'PH-1 — Phone test item' });
  // the signed quantity sits in a narrow column like the other number fields
  const item = await box('Item, line 1');
  expect((await box('Quantity, line 1')).width).toBeLessThan(item.width / 2);
  await page.getByLabel('Quantity, line 1').fill('12');
  await page.getByLabel('Cost per unit, line 1').fill('180');
  await page.getByRole('button', { name: 'Post adjustment' }).click();
  await expect(page.getByText('Posted', { exact: true })).toBeVisible();
});

test('phone: a sale line is a card, item across it, quantity / price / discount in one row', async () => {
  await page.goto(url('/sales/new'));
  await wideText(page);
  await page.getByLabel('From store').selectOption({ label: 'Main store' });
  await page.getByLabel('Item, line 1').selectOption({ label: 'PH-1 — Phone test item' });
  await expect(page.getByText('Available: 12')).toBeVisible();

  const item = await box('Item, line 1');
  const qty = await box('Quantity, line 1');
  const price = await box('Price, line 1');
  const discount = await box('Discount, line 1');
  // one row under the item, left to right, all inside the item's width
  expect(qty.y).toBeGreaterThan(item.y + item.height);
  expect(Math.abs(price.y - qty.y)).toBeLessThan(2);
  expect(Math.abs(discount.y - qty.y)).toBeLessThan(2);
  expect(qty.x).toBeLessThan(price.x);
  expect(price.x).toBeLessThan(discount.x);
  expect(discount.x + discount.width).toBeLessThanOrEqual(item.x + item.width + 1);
  // fields keep one height even beside the "Available" hint
  expect(Math.abs(price.height - qty.height)).toBeLessThan(2);
  // the hint is under the quantity
  const hint = (await page.getByText('Available: 12').boundingBox())!;
  expect(hint.y).toBeGreaterThan(qty.y + qty.height - 1);

  // header fields: the whole width, one under the other (Payment had a narrow fixed width)
  const store = await box('From store');
  const payment = await box('Payment type');
  expect(Math.abs(payment.width - store.width)).toBeLessThan(2);
  const m = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    document.documentElement.clientWidth,
  ]);
  expect(m[0]).toBe(m[1]);
  await page.screenshot({ path: `${shots}/sale-entry.png`, fullPage: true });
});

test('phone: a purchase line keeps quantity and unit price side by side', async () => {
  await page.goto(url('/purchases/new'));
  await wideText(page);
  await page.getByLabel('Item, line 1').selectOption({ label: 'PH-1 — Phone test item' });
  const qty = await box('Quantity, line 1');
  const price = await box('Unit price, line 1');
  expect(Math.abs(price.y - qty.y)).toBeLessThan(2);
  expect(qty.x).toBeLessThan(price.x);
  await page.screenshot({ path: `${shots}/purchase-entry.png`, fullPage: true });
});

test('a computer keeps the sale lines as a table row', async () => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(url('/sales/new'));
  await page.getByLabel('Item, line 1').selectOption({ label: 'PH-1 — Phone test item' });
  const item = await box('Item, line 1');
  const qty = await box('Quantity, line 1');
  expect(Math.abs(qty.y - item.y)).toBeLessThan(4);
  expect(qty.x).toBeGreaterThan(item.x + item.width);
  await page.setViewportSize(PHONE);
});

// D-155 step 4: touch details. On a phone everything tapped is at least 44 px tall (check boxes 22 px), text in
// fields is at least 16 px (an iPhone zooms in on smaller text), and a dialog fits the screen.
const TOUCH_PAGES = [
  ...MENU_PAGES,
  '/sales/new',
  '/purchases/new',
  '/items/new',
  '/adjustments/new',
  '/payments/new',
];

test('phone: every button and field on every menu page and form is big enough to tap, field text 16 px', async () => {
  for (const path of TOUCH_PAGES) {
    await page.goto(url(path));
    await page.waitForLoadState('networkidle');
    const small = await page.evaluate(tooSmall);
    expect({ path, small }).toEqual({ path, small: [] });
    if (path === '/items' || path === '/settings' || path === '/customers')
      await page.screenshot({ path: `${shots}/touch${path.replace('/', '-')}.png` });
  }
});

test('phone: a confirmation box fits the screen and its buttons share the width', async () => {
  await page.removeLocatorHandler(page.locator('.confirm-box'));
  await page.goto(url('/import'));
  await page.getByLabel('CSV file (UTF-8, first row = column names)').setInputFiles({
    name: 'items.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'sku,name,category,base_unit,default_price\nPH-3,Phone dialog item,Phone goods,pcs,10\n',
    ),
  });
  await page.getByRole('button', { name: 'Check file' }).click();
  await page.getByRole('button', { name: 'Import 1 row' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading')).toHaveText('Import 1 item?');
  const d = (await dialog.boundingBox())!;
  expect(d.x).toBeGreaterThanOrEqual(0);
  expect(d.y).toBeGreaterThanOrEqual(0);
  expect(d.x + d.width).toBeLessThanOrEqual(PHONE.width);
  expect(d.y + d.height).toBeLessThanOrEqual(PHONE.height);
  const no = (await dialog.locator('[data-answer="no"]').boundingBox())!;
  const yes = (await dialog.locator('[data-answer="yes"]').boundingBox())!;
  expect(no.height).toBeGreaterThanOrEqual(43.5);
  expect(no.width + yes.width).toBeGreaterThan(d.width * 0.7);
  await page.screenshot({ path: `${shots}/confirm.png` });
  await dialog.locator('[data-answer="no"]').click();
  await expect(dialog).toBeHidden();
  await acceptDialogs(page);
});

test('phone: the sign-in pages and the console sign-in are big enough to tap, field text 16 px', async ({
  browser,
}) => {
  const out = await browser.newPage({ viewport: PHONE, isMobile: true, hasTouch: true });
  for (const path of ['/login', '/forgot-password', '/admin/login']) {
    await out.goto(url(path));
    await out.waitForLoadState('networkidle');
    expect({ path, small: await out.evaluate(tooSmall) }).toEqual({ path, small: [] });
  }
  await out.close();
});

// D-155 step 6: real work on a phone. A vendor and a customer are added, a purchase brings stock in, a sale takes it
// out; every form and every posted document fits the screen.
const status = () => page.getByRole('status');
const fits = async (what: string) => {
  const w = await pageWidth(page);
  expect({ what, ...w }).toEqual({ what, scroll: w.client, client: w.client });
};
let purchasePath = '';
let salePath = '';

test('phone: add a vendor and a customer', async () => {
  await page.goto(url('/vendors'));
  await page.getByRole('button', { name: 'New vendor' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Phone Vendor PLC');
  await page.getByRole('button', { name: 'Add vendor' }).click();
  await expect(status()).toHaveText('Vendor "Phone Vendor PLC" added.');
  await fits('vendors');

  await page.goto(url('/customers'));
  await page.getByRole('button', { name: 'New customer' }).click();
  const form = page.locator('form', { has: page.getByRole('heading', { name: 'New customer' }) });
  await form.getByLabel('Name', { exact: true }).fill('Phone Buyer');
  await form.getByRole('button', { name: 'Add customer' }).click();
  await expect(status()).toHaveText('Customer "Phone Buyer" added.');
  await fits('customers');
});

test('phone: post a purchase; the posted purchase fits the screen', async () => {
  await page.goto(url('/purchases/new'));
  await page.getByRole('combobox', { name: /^Vendor/ }).selectOption({ label: 'Phone Vendor PLC' });
  await page.getByLabel('Receiving store').selectOption({ label: 'Main store' });
  await page.getByLabel('Item, line 1').selectOption({ label: 'PH-2 — Phone test case' });
  await page.getByLabel('Quantity, line 1').fill('10');
  await page.getByLabel('Unit price, line 1').fill('25');
  await expect(page.getByText('ETB 250.00').first()).toBeVisible();
  await fits('new purchase');
  await page.getByRole('button', { name: 'Post purchase' }).click();
  await expect(status()).toHaveText('Purchase posted. Stock is in.');
  purchasePath = new URL(page.url()).pathname;
  await expect(page.getByRole('row').filter({ hasText: 'PH-2' }).first()).toContainText('25.0000');
  await page.waitForLoadState('networkidle');
  await fits('posted purchase');
  await page.screenshot({ path: `${shots}/purchase-posted.png`, fullPage: true });
});

test('phone: post a cash sale; the posted sale fits the screen', async () => {
  await page.goto(url('/sales/new'));
  await page.getByLabel('Customer').selectOption({ label: 'Phone Buyer' });
  await page.getByLabel('From store').selectOption({ label: 'Main store' });
  await page.getByLabel('Item, line 1').selectOption({ label: 'PH-2 — Phone test case' });
  await expect(page.getByText('Available: 10')).toBeVisible();
  await page.getByLabel('Quantity, line 1').fill('3');
  await expect(page.getByText('ETB 120.00').first()).toBeVisible(); // 3 x 40
  await fits('new sale');
  await page.getByRole('button', { name: 'Post sale' }).click();
  await expect(status()).toContainText(/Sale SAL-\d+ posted\./);
  salePath = new URL(page.url()).pathname;
  await expect(page.getByText('Paid', { exact: true }).first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await fits('posted sale');
  await page.screenshot({ path: `${shots}/sale-posted.png`, fullPage: true });

  // the stock page shows what is left: 10 bought - 3 sold
  await page.goto(url('/stock'));
  await expect(page.getByRole('row').filter({ hasText: 'PH-2' }).first()).toContainText('7.000');
});

// D-155 step 5: the dashboard (after the sale above, so it has a sales chart). Its only wide table (the chart's
// "Show as table") stays a table and scrolls inside its own box; the page itself never scrolls sideways.
test('phone: the dashboard fits, also with the chart shown as a table', async () => {
  await page.goto(url('/dashboard'));
  await page.waitForLoadState('networkidle');
  await page.getByText('Show as table').click();
  const table = page.locator('main table[data-keep-table]');
  await expect(table).toBeVisible();
  await expect(table.locator('thead')).toBeVisible(); // a table, not cards
  const w = await pageWidth(page);
  expect(w.scroll).toBe(w.client);
  // the table's box stays inside the screen
  const b = (await page.locator('main details.as-table').boundingBox())!;
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(PHONE.width);
  await table.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${shots}/dashboard-table.png` });
});

// The pages the owner gets screenshots of: every menu page, the new-document forms and the posted documents above.
const screens = () => [
  ...MENU_PAGES,
  '/sales/new',
  '/purchases/new',
  '/purchase-orders/new',
  '/transfers/new',
  '/adjustments/new',
  '/payments/new',
  '/items/new',
  salePath,
  purchasePath,
];

test('tablet, upright and on its side: no page scrolls sideways, big enough to tap, number fields wide enough', async () => {
  for (const size of [TABLET, TABLET_WIDE]) {
    await page.setViewportSize(size);
    // upright (768): the menu is behind ☰ so forms get the whole width; on its side (1024): the menu stays
    await page.goto(url('/sales'));
    if (size === TABLET) await expect(menuButton()).toBeVisible();
    else await expect(salesLink()).toBeVisible();
    for (const path of screens()) {
      await page.goto(url(path));
      await page.waitForLoadState('networkidle');
      await wideText(page);
      const w = await pageWidth(page);
      const small = await page.evaluate(tooSmall); // a tablet is a touch screen: finger-sized taps too
      const narrow = await page.evaluate(narrowNumbers);
      expect({ size: size.width, path, ...w, small, narrow }).toEqual({
        size: size.width,
        path,
        scroll: w.client,
        client: w.client,
        small: [],
        narrow: [],
      });
    }
  }
  await page.setViewportSize(PHONE);
});

test('screenshots of every screen at phone, tablet and computer size (test-results/phone/screens/)', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  // the computer is a mouse screen, not a touch one: its own page, signed in again
  const computer = await browser.newPage({ viewport: COMPUTER });
  computer.on('pageerror', (e) => errors.push(e.message));
  await signIn(computer, 0);
  const sizes: [string, Page][] = [
    ['phone', page],
    ['tablet', page],
    ['computer', computer],
  ];
  for (const [name, p] of sizes) {
    if (name === 'tablet') await p.setViewportSize(TABLET);
    for (const path of screens()) {
      await p.goto(url(path));
      await p.waitForLoadState('networkidle');
      const file =
        path === salePath ? 'sale-posted' : path === purchasePath ? 'purchase-posted' : shotName(path);
      await p.screenshot({ path: `${shots}/screens/${name}/${file}.png`, fullPage: true });
    }
  }
  await computer.close();
  await page.setViewportSize(PHONE);
});
