// Browser tests (Playwright). Run: pnpm test:e2e   (needs the local PostgreSQL, like pnpm test; no Docker,
// no Mailpit). Setup builds the web app and starts its own servers on ports 3100/4100 against a throwaway
// database: see e2e/global-setup.ts. Test files: e2e/*.e2e.ts (a name vitest never picks up).
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: '*.e2e.ts',
  globalSetup: './e2e/global-setup.ts',
  // One worker: tests share two tenants, and the owner's PC has 8 GB of RAM.
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    ...devices['Desktop Chrome'],
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
});
