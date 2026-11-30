// The ezitrd.com landing site (D-147): plain HTML pages from apps/web/site/, assets from apps/web/public/site/.
// They are served ONLY on the apex host (ezitrd.com, www); on a tenant address the same paths redirect or 404.
// The pages are static except three placeholders filled here: the tenant address template (so links work on
// localhost and in production), the apex URL and the canonical URL. /am is the same page in Amharic.
import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { siteRequest } from './api';

export type SitePage = 'landing' | 'landing-am' | 'workspace' | 'confirm';

const FILES: Record<SitePage, string> = {
  landing: 'landing.html',
  'landing-am': 'landing.html',
  workspace: 'workspace.html',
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

export function isApex(request: Request): boolean {
  return siteRequest(request).apex;
}

export function apexUrl(request: Request, path: string): string {
  return siteRequest(request).apexUrl + path;
}

/** The page as a Response, or null when the request is not on the apex host. */
export async function sitePage(request: Request, page: SitePage): Promise<Response | null> {
  const info = siteRequest(request);
  if (!info.apex) return null;
  let html = await load(FILES[page]);
  const canonical = page === 'landing-am' ? `${info.apexUrl}/am` : `${info.apexUrl}/`;
  if (page === 'landing-am') {
    // Same markup, Amharic by default (assets/lang.js reads data-default-lang).
    html = html.replace('<html lang="en"', '<html lang="am" data-default-lang="am"');
  }
  html = html
    .replaceAll('{{TENANT_URL}}', attr(info.tenantUrl))
    .replaceAll('{{APEX}}', attr(info.apexUrl))
    .replaceAll('{{CANONICAL}}', attr(canonical));
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // Short cache: a wording or price change shows within minutes.
      'cache-control': 'public, max-age=300',
    },
  });
}

export const notFoundResponse = () =>
  new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });

export const redirectTo = (location: string) => new Response(null, { status: 307, headers: { location } });
