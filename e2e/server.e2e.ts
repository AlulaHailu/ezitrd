// The API runs inside the Next.js server (D-127): these tests go through the real route files
// (apps/web/src/app/api/[...path]/route.ts and app/health/route.ts), not through handle() directly.
//   - same URL for two businesses: each gets its own answer (from its signed token), never a cached one (no-store)
//   - Host and X-Forwarded-Host choose nothing (D-152): one address for every business
//   - logo upload: a multipart body through Next, stored in the database under the tenant (D-135), served only
//     with that tenant's token
import { expect, test, type APIRequestContext } from '@playwright/test';
import { WEB_PORT } from './global-setup';
import { signIn, tenant, url } from './support/helpers';
import { closeSql, filesPerTenant } from './support/sql';

test.describe.configure({ mode: 'serial' });

const alpha = () => tenant(0).subdomain;
const API = `http://127.0.0.1:${WEB_PORT}`;
test.afterAll(closeSql);

// A valid 2x2 PNG (the server re-encodes it with sharp).
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGNQaDgARAwQCgAkDgWBfAdHdAAAAABJRU5ErkJggg==',
  'base64',
);

/** Sign in through the API (both e2e Admins share one email, so pick the business by name) -> access token. */
async function tokenFor(request: APIRequestContext, i: 0 | 1): Promise<string> {
  const t = tenant(i);
  // The suite signs in more often than the real login limit allows: wait it out like signIn() does.
  const login = async (data: Record<string, string>) => {
    let r = await request.post(`${API}/api/auth/login`, { data });
    if (r.status() === 429) {
      test.info().setTimeout(test.info().timeout + 75_000);
      await new Promise((ok) => setTimeout(ok, 61_000));
      r = await request.post(`${API}/api/auth/login`, { data });
    }
    expect(r.status()).toBe(200);
    return r;
  };
  const first = await login({ email: t.email, password: t.password });
  const choices = ((await first.json()) as { chooseWorkspace: { id: string; name: string }[] }).chooseWorkspace;
  const workspaceId = choices.find((c) => c.name === t.name)!.id;
  const r = await login({ email: t.email, password: t.password, workspaceId });
  return ((await r.json()) as { accessToken: string }).accessToken;
}

const bearer = (token: string, more: Record<string, string> = {}) => ({ authorization: `Bearer ${token}`, ...more });

test('health answers from the one server', async ({ request }) => {
  const r = await request.get(`http://127.0.0.1:${WEB_PORT}/health`);
  expect(r.status()).toBe(200);
  expect(await r.json()).toEqual({ ok: true });
});

test('same URL for two businesses: each its own answer from its token, never cached; Host chooses nothing', async ({
  request,
}) => {
  const ta = await tokenFor(request, 0);
  const tb = await tokenFor(request, 1);
  const a = await request.get(`${API}/api/me`, { headers: bearer(ta) });
  const b = await request.get(`${API}/api/me`, { headers: bearer(tb) });
  // A token of alpha with headers claiming another host is still alpha (D-152: the host is not read).
  const spoofed = await request.get(`${API}/api/me`, {
    headers: bearer(ta, { 'X-Forwarded-Host': `${tenant(1).subdomain}.localhost:${WEB_PORT}` }),
  });

  expect(a.status()).toBe(200);
  expect(b.status()).toBe(200);
  expect(a.headers()['cache-control']).toBe('no-store');
  const name = async (r: typeof a) => JSON.stringify(await r.json());
  expect(await name(a)).toContain(tenant(0).name);
  expect(await name(b)).toContain(tenant(1).name);
  expect(await name(b)).not.toContain(tenant(0).name);
  expect(await name(spoofed)).toContain(tenant(0).name);
});

test('logo upload goes through Next, is stored in the database under the tenant and served only to that tenant', async ({
  page,
  request,
}) => {
  await signIn(page, 0);
  await page.goto(url('/settings'));
  // Wait until Settings has loaded the company: an upload before that would be overwritten by the late first answer.
  await expect(page.getByLabel('Company name')).toHaveValue(tenant(0).name);
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByRole('status')).toContainText('Logo updated.');
  await expect(page.getByAltText('Current logo')).toBeVisible();

  // One tenant_file row, owned by alpha (D-135).
  expect(await filesPerTenant()).toEqual({ [alpha()]: 1 });

  // D-152: the logo is served only with a token: alpha's token gets it, beta's gets none, no token gets nothing.
  const ta = await tokenFor(request, 0);
  const tb = await tokenFor(request, 1);
  const logoA = await request.get(`${API}/api/branding/logo`, { headers: bearer(ta) });
  expect(logoA.status()).toBe(200);
  expect(logoA.headers()['content-type']).toContain('image/png');
  expect((await request.get(`${API}/api/branding/logo`, { headers: bearer(tb) })).status()).toBe(404);
  expect((await request.get(`${API}/api/branding/logo`)).status()).toBe(401);
  expect((await request.get(`${API}/api/public/logo`)).status()).toBe(404);
  // The side menu shows it (fetched with the token, D-152).
  await expect(page.locator('.brandrow img')).toBeVisible();

  // Clean up so other tests see the default logo.
  await page.goto(url('/settings'));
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

  const res = await page.goto(url('/login'));
  const csp = res?.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(res?.headers()['strict-transport-security']).toContain('max-age=31536000');

  await signIn(page, 0);
  for (const path of ['/dashboard', '/items', '/stock', '/reports', '/receivables', '/sales', '/purchases', '/settings']) {
    await page.goto(url(path));
    await expect(page.locator('main')).toBeVisible();
    await page.waitForLoadState('networkidle');
  }
  expect(violations).toEqual([]);
});
