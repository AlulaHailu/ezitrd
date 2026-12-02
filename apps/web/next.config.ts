import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
// Repo-root .env (database, JWT secret, mail...): the API runs inside this server (D-127). Real environment
// variables win.
try {
  process.loadEnvFile(join(root, '.env'));
} catch {
  /* no .env: fine in CI */
}

// D-145, production builds only (`next dev` needs eval and a websocket for hot reload):
// - CSP: scripts, styles, images and API calls only from this site; never framed; forms post only here. Next.js
//   writes small inline scripts into each page, so script-src keeps 'unsafe-inline' (a nonce would make every
//   page dynamic); still no script or data can come from or go to another site.
// - HSTS: after the first visit the browser uses HTTPS only for a year (browsers ignore it over plain http, so
//   the localhost browser tests are not affected).
const productionHeaders =
  process.env.NODE_ENV === 'production'
    ? [
        {
          key: 'Content-Security-Policy',
          value: [
            "default-src 'self'",
            "script-src 'self' 'unsafe-inline'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob:",
            "font-src 'self'",
            "connect-src 'self'",
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
            "frame-ancestors 'none'",
          ].join('; '),
        },
        { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
      ]
    : [];

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Browser tests build into .next-e2e so they never overwrite the developer's .next (see e2e/global-setup.ts).
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  // Our workspace packages are TypeScript source; Next compiles them. The backend (@ezitrd/api and what it
  // uses) is imported only by src/server/api.ts, which the /api/* and /health route files call.
  transpilePackages: ['@ezitrd/shared', '@ezitrd/api', '@ezitrd/db', '@ezitrd/stock-engine'],
  // Native or Node-only modules: loaded from node_modules at run time, never bundled.
  serverExternalPackages: ['argon2', 'sharp', 'pg', 'pino'],
  outputFileTracingRoot: root,
  turbopack: { root },
  async headers() {
    return [
      // D-153: the platform admin console is never indexed (also set in its pages' metadata).
      { source: '/admin/:path*', headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }] },
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
          ...productionHeaders,
        ],
      },
    ];
  },
};

export default config;
