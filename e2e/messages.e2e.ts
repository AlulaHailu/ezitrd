// D-144: no browser pop-ups or validation bubbles; the app shows its own messages. Checks the form messages on
// the sign-in page, the in-app confirmation box (Go back, Escape, click outside: nothing changes), the in-app
// "Page not found", and that the browser never opened a native dialog. Leaves tenant 0's tax setting as it was.
import { expect, test } from '@playwright/test';
import { signIn, tenant, url } from './support/helpers';

test('form checks are in-app messages, not browser bubbles', async ({ page }) => {
  const native: string[] = [];
  page.on('dialog', (d) => {
    native.push(d.message());
    void d.dismiss();
  });
  await page.goto(url(tenant(0).subdomain, '/login'));
  await page.waitForLoadState('networkidle');
  const email = page.getByLabel('Email');
  const message = page.locator('.form-check');

  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(message).toHaveText('Email is required.');
  await expect(email).toHaveAttribute('aria-invalid', 'true');
  await expect(email).toBeFocused();
  // The browser's own bubble text is empty because we cancelled it; the form was not sent.
  expect(await email.evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true);
  await expect(page).toHaveURL(/\/login/);

  await email.fill('not-an-email');
  await expect(message).toHaveText('Enter an email address like name@example.com.');
  await email.fill('someone@example.com');
  await expect(message).toHaveCount(0);
  await expect(email).not.toHaveAttribute('aria-invalid', 'true');

  // Next empty field gets its own message.
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(message).toHaveText('Password is required.');
  expect(native).toEqual([]);
});

test('confirmation is an in-app box; Go back, Escape and clicking outside change nothing', async ({
  page,
}) => {
  const native: string[] = [];
  page.on('dialog', (d) => {
    native.push(d.message());
    void d.dismiss();
  });
  await signIn(page, 0);
  await page.goto(url(tenant(0).subdomain, '/settings'));
  const turnOn = page.getByRole('button', { name: 'Turn tax on', exact: true });
  const box = page.getByRole('alertdialog', { name: 'Turn tax on?' });

  await turnOn.click();
  await expect(box).toBeVisible();
  await expect(box).toContainText('Tax fields will appear on items, sales and purchases.');
  // Not a dangerous action: focus starts on the "yes" button (for discard/cancel/delete it starts on "no").
  await expect(box.getByRole('button', { name: 'Yes, turn tax on' })).toBeFocused();
  await page.screenshot({ path: 'test-results/messages/confirm-box.png' });
  await box.getByRole('button', { name: 'Go back' }).click();
  await expect(box).toHaveCount(0);
  await expect(turnOn).toBeVisible(); // still off

  await turnOn.click();
  await expect(box).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);

  await turnOn.click();
  await page.mouse.click(5, 5); // outside the box
  await expect(box).toHaveCount(0);
  await expect(turnOn).toBeVisible();
  expect(native).toEqual([]);
});

test('unknown page: in-app "Page not found"', async ({ page }) => {
  await page.goto(url(tenant(0).subdomain, '/no-such-page'));
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to the dashboard' })).toBeVisible();
});
