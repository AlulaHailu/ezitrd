// The API runs inside the Next.js server (D-127): these tests go through the real route files
// (apps/web/src/app/api/[...path]/route.ts and app/health/route.ts), not through handle() directly.
//   - same URL on two tenants: each gets its own answer, never a cached one (no-store)
//   - a spoofed X-Forwarded-Host never changes the tenant (D-129)
//   - logo upload: a multipart body through Next, stored under the tenant's folder, served only to that tenant
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { WEB_PORT } from './global-setup';
import { signIn, tenant, url } from './support/helpers';

test.describe.configure({ mode: 'serial' });

const alpha = () => tenant(0).subdomain;
const beta = () => tenant(1).subdomain;
const storage = join(import.meta.dirname, '.logs', 'storage', 'tenants');

// A valid 2x2 PNG (the server re-encodes it with sharp).
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGNQaDgARAwQCgAkDgWBfAdHdAAAAABJRU5ErkJggg==',
  'base64',
);

/** fetch() from inside the page, so the request goes to <tenant>.localhost like the screens' own calls. */
async function inPage(page: Page, path: string, headers: Record<string, string> = {}) {
  return page.evaluate(
    async ([p, h]) => {
      const r = await fetch(p, { headers: h });
      const type = r.headers.get('content-type') ?? '';
      return {
        status: r.status,
        cacheControl: r.headers.get('cache-control'),
        body: type.includes('json') ? ((await r.json()) as Record<string, unknown>) : null,
      };
    },
    [path, headers] as const,
  );
}

test('health answers from the one server', async ({ request }) => {
  const r = await request.get(`http://127.0.0.1:${WEB_PORT}/health`);
  expect(r.status()).toBe(200);
  expect(await r.json()).toEqual({ ok: true });
});

test('same URL on two tenants: each its own answer, never cached; X-Forwarded-Host is ignored', async ({
  page,
}) => {
  await page.goto(url(alpha(), '/login'));
  const a = await inPage(page, '/api/public/branding');
  // A client claiming to be another tenant through X-Forwarded-Host still gets its own Host's tenant.
  const spoofed = await inPage(page, '/api/public/branding', {
    'X-Forwarded-Host': `${beta()}.localhost:${WEB_PORT}`,
  });
  await page.goto(url(beta(), '/login'));
  const b = await inPage(page, '/api/public/branding');

  expect(a.status).toBe(200);
  expect(b.status).toBe(200);
  expect(a.cacheControl).toBe('no-store');
  expect(a.body!.companyName).not.toBe(b.body!.companyName);
  expect(spoofed.body!.companyName).toBe(a.body!.companyName);
});

test('logo upload goes through Next, lands in the tenant folder and is served only to that tenant', async ({
  page,
}) => {
  await signIn(page, 0);
  await page.goto(url(alpha(), '/settings'));
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByRole('status')).toContainText('Logo updated.');
  await expect(page.getByAltText('Current logo')).toBeVisible();

  // Stored under STORAGE_DIR/tenants/<alpha's tenant id>/ (one tenant folder holds a file).
  const folders = existsSync(storage) ? readdirSync(storage) : [];
  expect(folders.filter((f) => readdirSync(join(storage, f), { recursive: true }).length > 0)).toHaveLength(
    1,
  );

  // Alpha's public logo is served; beta has none, and beta's address never serves alpha's file.
  expect((await inPage(page, '/api/public/logo')).status).toBe(200);
  await page.goto(url(beta(), '/login'));
  expect((await inPage(page, '/api/public/logo')).status).toBe(404);

  // Clean up so other tests see the default logo.
  await page.goto(url(alpha(), '/settings'));
  await page.getByRole('button', { name: 'Remove logo' }).click();
  await expect(page.getByRole('status')).toContainText('Logo removed.');
});
