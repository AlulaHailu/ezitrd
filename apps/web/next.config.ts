import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
// Repo-root .env (API_INTERNAL_URL etc.); real environment variables win.
try {
  process.loadEnvFile(join(root, '.env'));
} catch {
  /* no .env: fine in CI */
}

// The browser only ever talks to <tenant>.<domain>/api/*; Next forwards it to the API, which listens on
// 127.0.0.1 only. The API trusts X-Forwarded-Host from this proxy (TRUSTED_PROXIES) to find the tenant.
const api = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Browser tests build into .next-e2e so they never overwrite the developer's .next (see e2e/global-setup.ts).
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  transpilePackages: ['@ezitrd/shared'],
  outputFileTracingRoot: root,
  turbopack: { root },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${api}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
        ],
      },
    ];
  },
};

export default config;
