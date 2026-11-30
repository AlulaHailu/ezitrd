// The API runs inside the Next.js server (D-127): these tests go through the real route files
// (apps/web/src/app/api/[...path]/route.ts and app/health/route.ts), not through handle() directly.
//   - same URL on two tenants: each gets its own answer, never a cached one (no-store)
//   - a spoofed X-Forwarded-Host never changes the tenant (D-129)
//   - logo upload: a multipart body through Next, stored in the database under the tenant (D-135), served only
//     to that tenant
import { expect, test, type Page } from '@playwright/test';
import { WEB_PORT } from './global-setup';
import { signIn, tenant, url } from './support/helpers';
import { closeSql, filesPerTenant } from './support/sql';

test.describe.configure({ mode: 'serial' });

const alpha = () => tenant(0).subdomain;
const beta = () => tenant(1).subdomain;
test.afterAll(closeSql);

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

test('logo upload goes through Next, is stored in the database under the tenant and served only to that tenant', async ({
  page,
}) => {
  await signIn(page, 0);
  await page.goto(url(alpha(), '/settings'));
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByRole('status')).toContainText('Logo updated.');
  await expect(page.getByAltText('Current logo')).toBeVisible();

  // One tenant_file row, owned by alpha (D-135).
  expect(await filesPerTenant()).toEqual({ [alpha()]: 1 });

  // Alpha's public logo is served; beta has none, and beta's address never serves alpha's file.
  expect((await inPage(page, '/api/public/logo')).status).toBe(200);
  await page.goto(url(beta(), '/login'));
  expect((await inPage(page, '/api/public/logo')).status).toBe(404);

  // Clean up so other tests see the default logo.
  await page.goto(url(alpha(), '/settings'));
  await page.getByRole('button', { name: 'Remove logo' }).click();
  await expect(page.getByRole('status')).toContainText('Logo removed.');
  expect(await filesPerTenant()).toEqual({});
});

// D-145: production builds send a Content-Security-Policy and HSTS. Walk the main screens and fail on any
// policy violation, so a blocked script, style, image or call can never pass unnoticed.
test('security headers are sent and no screen breaks the content security policy', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (m) => {
    if (/content security policy/i.test(m.text())) violations.push(m.text());
  });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      console.error(`Content Security Policy violation: ${e.violatedDirective} ${e.blockedURI}`);
    });
  });

  const res = await page.goto(url(alpha(), '/login'));
  const csp = res?.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(res?.headers()['strict-transport-security']).toContain('max-age=31536000');

  await signIn(page, 0);
  for (const path of ['/dashboard', '/items', '/stock', '/reports', '/receivables', '/sales', '/purchases', '/settings']) {
    await page.goto(url(alpha(), path));
    await expect(page.locator('main')).toBeVisible();
    await page.waitForLoadState('networkidle');
  }
  expect(violations).toEqual([]);
});
