// API-level cross-tenant suite (docs/05 §8). Tests are GENERATED from ALL_ROUTES, so a new route is covered
// automatically, and the guards at the bottom fail if a route is added that the generators cannot cover.
import { sql } from '@ezitrd/db';
import { PRESET_ROLE_CODES, PRESET_ROLE_PERMISSIONS, type PresetRoleCode } from '@ezitrd/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALL_ROUTES } from '../src/routes/index';
import type { RouteDef } from '../src/http/route';
import {
  addUser,
  call,
  newTenant,
  startTestApp,
  type Session,
  type TestEnv,
  type TestTenant,
} from './helpers';

let env: TestEnv;
let A: TestTenant;
let B: TestTenant;
let bRoleId: string;
const usersByRole = {} as Record<PresetRoleCode, Session>;

const userRoutes = ALL_ROUTES.filter((r) => r.auth === 'user');
const label = (r: RouteDef) => `${r.method} ${r.url}`;

/** Fill :id with a value; everything else in the URL is static in Phase 1. */
const urlWith = (r: RouteDef, id: string) => r.url.replace(':id', id);
const RANDOM_ID = '00000000-0000-4000-8000-00000000abcd';

/** A body that passes validation where possible, so "allowed" requests reach the handler. */
function sampleBody(r: RouteDef): unknown {
  if (r.method === 'GET' || r.method === 'DELETE') return undefined;
  if (r.url === '/api/users/:id') return { fullName: 'Probe' };
  if (r.url === '/api/settings/branding') return { companyName: undefined };
  return {};
}

async function multipartPng(png: Buffer) {
  const boundary = '----ezitrdtest';
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="logo.png"\r\nContent-Type: image/png\r\n\r\n`,
    ),
    png,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

/** Snapshot of everything tenant B owns that Phase 1 routes could touch. */
async function snapshotB() {
  const q = (t: string) =>
    sql<Record<string, unknown>>`SELECT * FROM ${sql.table(t)} WHERE tenant_id = ${B.id} ORDER BY id`.execute(
      env.platform,
    );
  return JSON.stringify({
    users: (await q('app_user')).rows,
    roles: (await q('role')).rows,
    perms: (
      await sql`SELECT * FROM role_permission WHERE tenant_id = ${B.id} ORDER BY role_id, permission_key`.execute(
        env.platform,
      )
    ).rows,
    tokens: (
      await sql`SELECT id, used_at FROM auth_token WHERE tenant_id = ${B.id} ORDER BY id`.execute(
        env.platform,
      )
    ).rows,
    tenant: (await sql`SELECT * FROM tenant WHERE id = ${B.id}`.execute(env.platform)).rows,
    audit: (
      await sql`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = ${B.id}`.execute(env.platform)
    ).rows,
  });
}

beforeAll(async () => {
  env = await startTestApp();
  // Overlapping data on purpose: same admin email in both tenants.
  A = await newTenant(env, { adminEmail: 'owner@example.com' });
  B = await newTenant(env, { adminEmail: 'owner@example.com' });
  bRoleId = (
    await env.platform
      .selectFrom('role')
      .select('id')
      .where('tenant_id', '=', B.id)
      .where('code', '=', 'viewer')
      .executeTakeFirstOrThrow()
  ).id;
  for (const code of PRESET_ROLE_CODES)
    usersByRole[code] = code === 'admin' ? A.admin : await addUser(env, A, code);
}, 120_000);
afterAll(async () => env?.close());

describe('§8.5 a token from tenant A presented on tenant B host -> 404 on every signed-in route', () => {
  it.each(userRoutes.map((r) => [label(r), r] as const))('%s', async (_l, r) => {
    const before = await snapshotB();
    const res = await call(env.app, {
      method: r.method,
      url: urlWith(r, RANDOM_ID),
      host: B.host,
      token: A.admin.token,
      body: sampleBody(r),
    });
    expect(res.statusCode).toBe(404);
    expect(await snapshotB()).toBe(before);
  });
});

describe('§8.3 tenant B ids used by tenant A Admin -> 404 and no side effects', () => {
  const idRoutes = userRoutes.filter((r) => r.idOf);
  it('there are id routes to test', () => expect(idRoutes.length).toBeGreaterThan(0));

  it.each(idRoutes.map((r) => [label(r), r] as const))('%s', async (_l, r) => {
    const foreignId = r.idOf === 'app_user' ? B.admin.userId : bRoleId;
    const before = await snapshotB();
    const res = await call(env.app, {
      method: r.method,
      url: urlWith(r, foreignId),
      host: A.host,
      token: A.admin.token,
      body: sampleBody(r),
    });
    expect(res.statusCode).toBe(404);
    expect(await snapshotB()).toBe(before);
    // ...and it is indistinguishable from an id that exists nowhere
    const ghost = await call(env.app, {
      method: r.method,
      url: urlWith(r, RANDOM_ID),
      host: A.host,
      token: A.admin.token,
      body: sampleBody(r),
    });
    expect(res.body).toBe(ghost.body);
  });

  it('referencing B role id when creating a user in A is refused', async () => {
    const before = await snapshotB();
    const res = await call(env.app, {
      method: 'POST',
      url: '/api/users',
      host: A.host,
      token: A.admin.token,
      body: { email: 'x-ref@example.com', fullName: 'X', roleId: bRoleId },
    });
    expect(res.statusCode).toBe(400);
    expect(await snapshotB()).toBe(before);
  });
});

describe('§8.4 list endpoints never include tenant B data', () => {
  it('GET /api/users and /api/roles return only A rows', async () => {
    const bIds = new Set(
      (
        await sql<{
          id: string;
        }>`SELECT id FROM app_user WHERE tenant_id = ${B.id} UNION ALL SELECT id FROM role WHERE tenant_id = ${B.id}`.execute(
          env.platform,
        )
      ).rows.map((r) => r.id),
    );
    for (const url of ['/api/users', '/api/roles']) {
      const body = (await call(env.app, { url, host: A.host, token: A.admin.token })).body;
      for (const id of bIds) expect(body).not.toContain(id);
    }
  });

  it('no search / export / report / autocomplete / dashboard endpoints exist yet (add tests when they do)', () => {
    const risky = ALL_ROUTES.filter((r) =>
      /search|export|report|autocomplete|dashboard|suggest/i.test(r.url),
    );
    expect(risky.map(label)).toEqual([]);
  });
});

describe('§8.6 pooled connections at API level', () => {
  it('interleaved A and B requests on an app pool of size 1 never bleed', async () => {
    const tiny = await startTestApp({ appPoolMax: 1 });
    try {
      const aIds = new Set(
        (await env.platform.selectFrom('app_user').select('id').where('tenant_id', '=', A.id).execute()).map(
          (r) => r.id,
        ),
      );
      const bIds = new Set(
        (await env.platform.selectFrom('app_user').select('id').where('tenant_id', '=', B.id).execute()).map(
          (r) => r.id,
        ),
      );
      const reqs = Array.from({ length: 30 }, (_, i) => {
        const t = i % 2 === 0 ? A : B;
        return call(tiny.app, { url: '/api/users', host: t.host, token: t.admin.token }).then((res) => ({
          t,
          res,
        }));
      });
      for (const { t, res } of await Promise.all(reqs)) {
        expect(res.statusCode).toBe(200);
        const ids: string[] = res.json().users.map((u: { id: string }) => u.id);
        const mine = t === A ? aIds : bIds;
        expect(ids.length).toBeGreaterThan(0);
        expect(ids.every((id) => mine.has(id))).toBe(true);
      }
    } finally {
      await tiny.close();
    }
  });
});

describe('§8.8 files: logos cannot be fetched across tenants', () => {
  let aLogo: Buffer;
  beforeAll(async () => {
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#0F6E56' } })
      .png()
      .toBuffer();
    const mp = await multipartPng(png);
    const res = await env.app.inject({
      method: 'POST',
      url: '/api/settings/logo',
      remoteAddress: '10.1.1.1',
      headers: { host: A.host, authorization: `Bearer ${A.admin.token}`, ...mp.headers },
      payload: mp.payload,
    });
    expect(res.statusCode).toBe(200);
    aLogo = (await call(env.app, { url: '/api/public/logo', host: A.host })).rawPayload;
  });

  it('A host serves A logo; B host (no logo) serves nothing', async () => {
    expect(aLogo.length).toBeGreaterThan(0);
    expect((await call(env.app, { url: '/api/public/logo', host: B.host })).statusCode).toBe(404);
  });

  it('path guessing does not work', async () => {
    const aKey = (
      await env.platform
        .selectFrom('tenant')
        .select('logo_path')
        .where('id', '=', A.id)
        .executeTakeFirstOrThrow()
    ).logo_path!;
    for (const url of [
      `/${aKey}`,
      `/storage/${aKey}`,
      `/api/public/logo/../../${aKey}`,
      `/api/public/logo?path=${aKey}`,
      `/api/public/${aKey}`,
    ]) {
      const res = await call(env.app, { url, host: B.host });
      expect(res.statusCode, url).toBe(404);
    }
  });

  it('even if B logo_path pointed at A file, B host refuses it', async () => {
    const aKey = (
      await env.platform
        .selectFrom('tenant')
        .select('logo_path')
        .where('id', '=', A.id)
        .executeTakeFirstOrThrow()
    ).logo_path!;
    await sql`UPDATE tenant SET logo_path = ${aKey} WHERE id = ${B.id}`.execute(env.platform);
    try {
      expect((await call(env.app, { url: '/api/public/logo', host: B.host })).statusCode).toBe(404);
    } finally {
      await sql`UPDATE tenant SET logo_path = NULL WHERE id = ${B.id}`.execute(env.platform);
    }
  });

  it('rejects SVG and non-images, whatever the client claims', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const mp = await multipartPng(svg); // labelled image/png on purpose
    const res = await env.app.inject({
      method: 'POST',
      url: '/api/settings/logo',
      remoteAddress: '10.1.1.2',
      headers: { host: A.host, authorization: `Bearer ${A.admin.token}`, ...mp.headers },
      payload: mp.payload,
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('Host header trust', () => {
  it('X-Forwarded-Host from an untrusted client is ignored', async () => {
    const res = await call(env.app, {
      url: '/api/public/branding',
      host: A.host,
      ip: '203.0.113.7',
      headers: { 'x-forwarded-host': B.host },
    });
    expect(res.json().companyName).toBe(`${A.subdomain} PLC`);
  });

  it('X-Forwarded-Host from the trusted proxy is honoured', async () => {
    const res = await call(env.app, {
      url: '/api/public/branding',
      host: '127.0.0.1:4000',
      ip: '127.0.0.1',
      headers: { 'x-forwarded-host': B.host },
    });
    expect(res.json().companyName).toBe(`${B.subdomain} PLC`);
  });

  it.each([
    'ezitrd.test',
    'evil.com',
    'acme.ezitrd.test.evil.com',
    'a.b.ezitrd.test',
    'UPPER_case.ezitrd.test',
    '-bad-.ezitrd.test',
  ])('host %s resolves to nothing', async (host) => {
    expect((await call(env.app, { url: '/api/public/branding', host })).statusCode).toBe(404);
  });
});

describe('§8.11 role matrix: every signed-in route x every preset role', () => {
  const cases = userRoutes.flatMap((r) =>
    PRESET_ROLE_CODES.map((role) => [`${label(r)} as ${role}`, r, role] as const),
  );
  it.each(cases)('%s', async (_l, r, role) => {
    const allowed =
      r.auth === 'user' &&
      (r.permission === 'signed-in' || PRESET_ROLE_PERMISSIONS[role].includes(r.permission));
    // Skip routes whose real effect would break later cases (none in Phase 1 except deleting the logo: harmless).
    const res = await call(env.app, {
      method: r.method,
      url: urlWith(r, RANDOM_ID),
      host: A.host,
      token: usersByRole[role].token,
      body: sampleBody(r),
    });
    if (allowed) {
      expect(
        [401, 403],
        `${label(r)} should be allowed for ${role}, got ${res.statusCode} ${res.body}`,
      ).not.toContain(res.statusCode);
    } else {
      expect(res.statusCode, `${label(r)} should be forbidden for ${role}`).toBe(403);
    }
  });
});

describe('route table guards (so new routes cannot dodge the generated tests)', () => {
  it('every signed-in route with :id declares which table the id belongs to', () => {
    const missing = userRoutes.filter((r) => r.url.includes(':id') && !r.idOf).map(label);
    expect(missing).toEqual([]);
  });

  it('every public route is on the reviewed allow-list', () => {
    const PUBLIC_OK = [
      'POST /api/auth/login',
      'POST /api/auth/refresh',
      'POST /api/auth/logout',
      'POST /api/auth/forgot-password',
      'POST /api/auth/reset-password',
      'POST /api/auth/accept-invite',
      'GET /api/public/branding',
      'GET /api/public/logo',
    ];
    expect(
      ALL_ROUTES.filter((r) => r.auth === 'public')
        .map(label)
        .sort(),
    ).toEqual([...PUBLIC_OK].sort());
  });

  it('no two routes share method + url', () => {
    const labels = ALL_ROUTES.map(label);
    expect(new Set(labels).size).toBe(labels.length);
  });
});
