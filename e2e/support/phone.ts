// Screen sizes and checks shared by the phone browser tests (D-155): the business app (phone.e2e.ts) and the
// platform console (admin.e2e.ts).
import type { Page } from '@playwright/test';

export const PHONE = { width: 390, height: 844 };
/** A tablet upright (iPad) and on its side: both above the 720 px phone rule, so they get the computer layout. */
export const TABLET = { width: 768, height: 1024 };
export const TABLET_WIDE = { width: 1024, height: 768 };
export const COMPUTER = { width: 1366, height: 768 };

/** The page's own width and how wide its content is: equal = no sideways scrolling. */
export async function pageWidth(page: Page) {
  return page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
}

/** Runs in the page: every visible button or field that is too small to tap or has field text under 16 px.
 *  `extra`: more things to tap, as a CSS selector (e.g. the console menu's links). */
export const tooSmall = (extra?: string) => {
  const out: string[] = [];
  for (const el of document.querySelectorAll<HTMLElement>(
    `button, .btn, input, select, textarea, .subnav a, .crumbs a${extra ? `, ${extra}` : ''}`,
  )) {
    if (!el.checkVisibility({ visibilityProperty: true })) continue;
    const type = el instanceof HTMLInputElement ? el.type : '';
    if (type === 'hidden' || type === 'file') continue;
    const r = el.getBoundingClientRect();
    const name = (el.getAttribute('aria-label') || el.textContent || el.id || el.tagName).trim().slice(0, 40);
    if (type === 'checkbox' || type === 'radio') {
      if (r.height < 21.5) out.push(`box "${name}" ${r.height}`);
      continue;
    }
    if (r.height < 43.5) out.push(`${el.tagName} "${name}" ${r.height}`);
    if (
      el.matches('input:not([type=color]), select, textarea') &&
      Number(getComputedStyle(el).fontSize.replace('px', '')) < 16 // a CSS size, not money
    )
      out.push(`text "${name}" ${getComputedStyle(el).fontSize}`);
  }
  return out;
};

/** Runs in the page: number fields in a document line (quantity, price, ...) narrower than 64 px: too narrow to
 *  type a figure into. */
export const narrowNumbers = () =>
  [
    ...document.querySelectorAll<HTMLInputElement>(
      'main table input:is([inputmode], [type=number], [data-number])',
    ),
  ]
    .filter((el) => el.checkVisibility() && el.getBoundingClientRect().width < 64)
    .map(
      (el) => `"${el.getAttribute('aria-label') ?? el.name}" ${Math.round(el.getBoundingClientRect().width)}`,
    );

/** File name for a screenshot of a path: '/sales/new' -> 'sales-new', '/admin' -> 'admin'. */
export const shotName = (path: string) => path.replace(/^\//, '').replace(/[/#?=]+/g, '-') || 'home';

/**
 * Draws the page in a wide font (Verdana here, DejaVu Sans on the Linux CI machine) until the next page load.
 * Layout checks run with it so they hold for wider text too: CI's Linux font is wider than Windows' Segoe UI, and
 * a phone with a bigger text setting is wider still (a label wrapping onto two lines, a page a few px too wide).
 */
export async function wideText(page: Page) {
  await page.addStyleTag({
    content: "*:not(svg, svg *) { font-family: Verdana, 'DejaVu Sans', sans-serif !important; }",
  });
}
