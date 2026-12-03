// D-155 phones: on a 390 px screen the menu is behind ☰ (the page starts at the top), opens as a panel, keeps focus
// inside, closes on Escape / a tap outside / a page change / a wide screen; the language switch and Sign out live
// inside the panel. On a computer nothing changes. Screenshots in test-results/phone/.
import { expect, test, type Page } from '@playwright/test';
import { signIn, url } from './support/helpers';

test.describe.configure({ mode: 'serial' });

const PHONE = { width: 390, height: 844 };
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
