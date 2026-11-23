// The TypeScript permission keys and preset roles must equal what 0008 seeds into a real tenant.
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { testDbs, seedTwoTenants } from '@ezitrd/db/testing';
import { withTenant, type AppDb, type PlatformDb } from '@ezitrd/db';
import { PERMISSION_KEYS, PRESET_ROLE_CODES, PRESET_ROLE_PERMISSIONS } from '../src/permissions';

let app: AppDb;
let platform: PlatformDb;
let tenantId: string;

beforeAll(async () => {
  ({ app, platform } = testDbs(inject('testDb')));
  tenantId = (await seedTwoTenants(platform)).a.id;
});
afterAll(async () => {
  await app?.destroy();
  await platform?.destroy();
});

it('keys are unique', () => expect(new Set(PERMISSION_KEYS).size).toBe(PERMISSION_KEYS.length));

it('each preset role in the database has exactly the documented permissions', async () => {
  const rows = await withTenant(app, tenantId, (trx) =>
    trx
      .selectFrom('role')
      .innerJoin('role_permission', (j) =>
        j
          .onRef('role_permission.role_id', '=', 'role.id')
          .onRef('role_permission.tenant_id', '=', 'role.tenant_id'),
      )
      .select(['role.code', 'role_permission.permission_key'])
      .execute(),
  );
  for (const code of PRESET_ROLE_CODES) {
    const inDb = rows
      .filter((r) => r.code === code)
      .map((r) => r.permission_key)
      .sort();
    expect(inDb, code).toEqual([...PRESET_ROLE_PERMISSIONS[code]].sort());
  }
  expect([...new Set(rows.map((r) => r.permission_key))].sort()).toEqual([...PERMISSION_KEYS].sort());
});
