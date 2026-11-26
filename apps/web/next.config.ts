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
