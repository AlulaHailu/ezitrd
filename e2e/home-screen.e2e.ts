// D-155 step 7: "Add to home screen". The web app manifest, its icons, the iPhone tags, and that the production
// CSP lets the browser read them (this suite runs a production build, so the CSP is on). Chromium is asked
// through its DevTools protocol what it found: the parsed manifest and why it would not offer to install.
import { expect, test, type Page } from '@playwright/test';
import { url } from './support/helpers';

test.describe.configure({ mode: 'serial' });

/** Width x height from a PNG's header (IHDR). */
function pngSize(b: Buffer): string {
  expect(b.subarray(1, 4).toString('latin1')).toBe('PNG');
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
}

type Manifest = {
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  theme_color: string;
  background_color: string;
  icons: { src: string; sizes: string; type: string; purpose: string }[];
};

test('the manifest names EziTrd, starts at the dashboard, opens without the browser bar', async ({
  request,
}) => {
  const r = await request.get(url('/manifest.webmanifest'));
  expect(r.status()).toBe(200);
  expect(r.headers()['content-type']).toContain('application/manifest+json');
  const m = (await r.json()) as Manifest;
  expect(m).toMatchObject({
    name: 'EziTrd',
    short_name: 'EziTrd',
    start_url: '/dashboard',
    scope: '/',
    display: 'standalone',
    theme_color: '#0f5b43',
    background_color: '#ffffff',
  });
  // Android needs 192 and 512; the maskable one may be cut to a circle.
  expect(m.icons.map((i) => `${i.sizes} ${i.purpose}`).sort()).toEqual([
    '192x192 any',
    '512x512 any',
    '512x512 maskable',
  ]);
  for (const icon of m.icons) {
    const png = await request.get(url(icon.src));
    expect(png.status(), icon.src).toBe(200);
    expect(png.headers()['content-type']).toBe('image/png');
    expect(pngSize(await png.body()), icon.src).toBe(icon.sizes);
  }
});

/** Tab icons on every page: SVG first (sharp at any density), PNG for browsers without SVG tab icons. */
const TAB_ICONS = ['/icons/favicon.svg', '/icons/favicon-48.png'];

async function headTags(page: Page) {
  return page.evaluate(() => {
    const attr = (sel: string, a: string) => document.head.querySelector(sel)?.getAttribute(a) ?? null;
    return {
      manifest: attr('link[rel="manifest"]', 'href'),
      apple: attr('link[rel="apple-touch-icon"]', 'href'),
      icons: [...document.head.querySelectorAll('link[rel="icon"]')].map((l) => l.getAttribute('href')),
      appleTitle: attr('meta[name="apple-mobile-web-app-title"]', 'content'),
      capable: attr('meta[name="mobile-web-app-capable"]', 'content'),
    };
  });
}

test('sign-in page and app pages link the manifest and the iPhone icon; the CSP allows them', async ({
  page,
  request,
}) => {
  const blocked: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy|Manifest/i.test(m.text())) blocked.push(m.text());
  });

  // Signed out, the start address leads to the sign-in page (and back to the dashboard after it).
  await page.goto(url('/dashboard'));
  await expect(page).toHaveURL(/\/login\?next=%2Fdashboard/);
  const tags = await headTags(page);
  expect(tags).toEqual({
    manifest: '/manifest.webmanifest',
    apple: '/icons/apple-touch-icon.png',
    icons: TAB_ICONS,
    appleTitle: 'EziTrd',
    capable: 'yes',
  });
  const apple = await request.get(url(tags.apple!));
  expect(pngSize(await apple.body())).toBe('180x180');

  // What Chromium itself read: the manifest fetched under the CSP, no parse errors.
  const cdp = await page.context().newCDPSession(page);
  const got = (await cdp.send('Page.getAppManifest')) as {
    url: string;
    errors: { message: string }[];
    data?: string;
  };
  expect(got.url).toMatch(/\/manifest\.webmanifest$/);
  expect(got.errors).toEqual([]);
  expect(JSON.parse(got.data!).name).toBe('EziTrd');
  // Why Chromium would not offer "Install app" (empty = it would). Experimental in the protocol: if this build
  // does not have it, skip only this part.
  const inst = (await cdp.send('Page.getInstallabilityErrors').catch(() => null)) as {
    installabilityErrors: { errorId: string }[];
  } | null;
  if (inst) expect(inst.installabilityErrors.map((e) => e.errorId)).toEqual([]);

  expect(blocked).toEqual([]);
});

test('the platform console has the same EziTrd icon', async ({ page }) => {
  await page.goto(url('/admin/login'));
  const tags = await headTags(page);
  expect(tags.apple).toBe('/icons/apple-touch-icon.png');
  expect(tags.icons).toEqual(TAB_ICONS);
});

test('the landing page uses the same icons', async ({ page }) => {
  await page.goto(url('/'));
  const tags = await headTags(page);
  expect(tags.apple).toBe('/icons/apple-touch-icon.png');
  expect(tags.icons).toEqual(TAB_ICONS);
});

test('the tab icon is the mark on a white circle with clear corners (visible on dark tab bars)', async ({
  page,
  request,
}) => {
  const svg = await request.get(url('/icons/favicon.svg'));
  expect(svg.status()).toBe(200);
  expect(svg.headers()['content-type']).toContain('image/svg+xml');
  await page.goto(url('/login'));
  // Draw each tab icon at 48 px in the page and read pixels: a corner is see-through, the rim is white, the
  // middle is the mark's green.
  for (const src of TAB_ICONS) {
    const px = await page.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = c.height = 48;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0, 48, 48);
      const at = (x: number, y: number) => [...g.getImageData(x, y, 1, 1).data];
      return { corner: at(1, 1), rim: at(24, 2), mark: at(12, 24) };
    }, src);
    expect(px.corner[3], src).toBe(0);
    expect(px.rim, src).toEqual([255, 255, 255, 255]);
    expect(px.mark[1], src).toBeGreaterThan(px.mark[0] + 40); // green
  }
});
