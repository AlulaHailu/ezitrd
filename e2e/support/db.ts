// Browser-test database helper, run with tsx by e2e/global-setup.ts (tsx runs the workspace's TypeScript
// the same way the other CLIs do).
//   tsx e2e/support/db.ts create  -> creates a throwaway ezitrd_test_* database (bootstrap + all migrations),
//                                    two tenants with an invited Admin each; prints JSON on the last line
//   tsx e2e/support/db.ts drop <name>
// Never touches the dev database: names always start with ezitrd_test_ (dropTestDatabase refuses others).
import { createTestDatabase, dropTestDatabase } from '../../packages/db/src/testing';
import { loadConfig } from '../../packages/api/src/config';
import { createTenant, openPlatformDb } from '../../packages/api/src/platform/tenants';

try {
  process.loadEnvFile('.env');
} catch {
  /* CI sets real environment variables */
}

export const E2E_WEB_PORT = 3100;
export const E2E_API_PORT = 4100;

const [cmd, arg] = process.argv.slice(2);

if (cmd === 'create') {
  const database = await createTestDatabase();
  const config = loadConfig({
    PG_DATABASE: database,
    PUBLIC_WEB_URL_TEMPLATE: `http://{subdomain}.localhost:${E2E_WEB_PORT}`,
  });
  const db = openPlatformDb(config);
  const tenants = [];
  for (const [subdomain, companyName] of [
    ['e2e-alpha', 'Alpha Trading PLC'],
    ['e2e-beta', 'Beta Wholesale PLC'],
  ] as const) {
    const r = await createTenant(db, config, {
      subdomain,
      companyName,
      adminEmail: 'owner@example.com',
      adminName: 'Owner',
    });
    tenants.push({ subdomain, inviteToken: new URL(r.inviteLink).searchParams.get('token') });
  }
  await db.destroy();
  console.log(JSON.stringify({ database, tenants }));
} else if (cmd === 'drop' && arg) {
  await dropTestDatabase(arg);
} else {
  console.error('usage: tsx e2e/support/db.ts create | drop <database>');
  process.exit(2);
}
