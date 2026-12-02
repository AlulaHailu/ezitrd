// The ezitrd.com landing site (D-147): plain HTML pages from apps/web/site/, assets from apps/web/public/site/.
// D-152: one address for every business, so the pages are served on every request (no host check). The pages are
// static except two placeholders filled here: the site URL and the canonical URL. /am is the same page in Amharic.
import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { publicSiteUrl } from './api';

export type SitePage = 'landing' | 'landing-am' | 'confirm';

const FILES: Record<SitePage, string> = {
  landing: 'landing.html',
  'landing-am': 'landing.html',
  confirm: 'confirm.html',
};

// `pnpm dev` / `next start` run in apps/web, where site/ lives. Cached after the first read except in dev.
const cache = new Map<string, string>();
async function load(file: string): Promise<string> {
  const hit = cache.get(file);
  if (hit !== undefined) return hit;
  const text = await readFile(join(process.cwd(), 'site', file), 'utf8');
  if (process.env.NODE_ENV === 'production') cache.set(file, text);
  return text;
}

const attr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** The page as a Response. */
export async function sitePage(page: SitePage): Promise<Response> {
  const site = publicSiteUrl();
  let html = await load(FILES[page]);
  const canonical = page === 'landing-am' ? `${site}/am` : `${site}/`;
  if (page === 'landing-am') {
    // Same markup, Amharic by default (assets/lang.js reads data-default-lang).
    html = html.replace('<html lang="en"', '<html lang="am" data-default-lang="am"');
  }
  html = html.replaceAll('{{APEX}}', attr(site)).replaceAll('{{CANONICAL}}', attr(canonical));
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // Short cache: a wording or price change shows within minutes.
      'cache-control': 'public, max-age=300',
    },
  });
}

export const redirectTo = (location: string) => new Response(null, { status: 307, headers: { location } });
