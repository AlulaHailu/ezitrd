// Playwright global setup: everything the browser tests need, isolated from the developer's own work.
//   1. a throwaway ezitrd_test_* database with two tenants (e2e/support/db.ts)
//   2. a production build of the web app into apps/web/.next-e2e (skip with E2E_SKIP_BUILD=1 when unchanged)
//   3. the API on 127.0.0.1:4100 and the web app on :3100 (dev servers on 4000/3000 keep running untouched)
//   4. each tenant's Admin accepts the invite (sets a password) through the real API
// The returned function stops both servers and drops the database. Server logs: e2e/.logs/.
import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, openSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';

export const WEB_PORT = 3100;
export const API_PORT = 4100;
export const PASSWORD = 'E2e-Owner-Password-1';
const root = join(import.meta.dirname, '..');
const logs = join(root, 'e2e', '.logs');

export interface E2eState {
  database: string;
  tenants: { subdomain: string; email: string; password: string }[];
}

const run = (cmd: string, env: Record<string, string> = {}) =>
  execSync(cmd, {
    cwd: root,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });

function start(name: string, cmd: string, env: Record<string, string>): ChildProcess {
  const out = openSync(join(logs, `${name}.log`), 'w');
  // detached on Linux/macOS makes the shell a process-group leader, so stop() can end the whole tree.
  return spawn(cmd, {
    cwd: root,
    env: { ...process.env, ...env },
    shell: true,
    detached: process.platform !== 'win32',
    stdio: ['ignore', out, out],
  });
}

function stop(p: ChildProcess) {
  if (p.pid === undefined || p.exitCode !== null) return;
  // shell: true starts a tree (shell -> pnpm -> node); kill all of it.
  try {
    if (process.platform === 'win32') execSync(`taskkill /pid ${p.pid} /T /F`, { stdio: 'ignore' });
    else process.kill(-p.pid, 'SIGTERM');
  } catch {
    /* already gone: nothing to stop */
  }
}

async function waitFor(url: string, timeoutMs: number) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const r = await fetch(url);
      if (r.status < 500) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${url} did not start within ${timeoutMs / 1000}s (see e2e/.logs/)`);
}

/** POST to the API with the tenant's Host header (fetch does not allow setting Host). */
function postToTenant(subdomain: string, path: string, body: unknown): Promise<number> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = request(
      {
        host: '127.0.0.1',
        port: API_PORT,
        path,
        method: 'POST',
        headers: {
          host: `${subdomain}.localhost`,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(data),
        },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      },
    );
    req.on('error', reject);
    req.end(data);
  });
}

export default async function globalSetup() {
  mkdirSync(logs, { recursive: true });
  const created = JSON.parse(run('pnpm exec tsx e2e/support/db.ts create').trim().split('\n').pop()!) as {
    database: string;
    tenants: { subdomain: string; inviteToken: string }[];
  };
  const procs: ChildProcess[] = [];
  const teardown = async () => {
    procs.forEach(stop);
    run(`pnpm exec tsx e2e/support/db.ts drop ${created.database}`);
  };

  try {
    const webEnv = { NEXT_DIST_DIR: '.next-e2e', API_INTERNAL_URL: `http://127.0.0.1:${API_PORT}` };
    if (process.env.E2E_SKIP_BUILD !== '1') run('pnpm --filter @ezitrd/web exec next build', webEnv);

    procs.push(
      start('api', 'pnpm --filter @ezitrd/api exec tsx src/server.ts', {
        PG_DATABASE: created.database,
        API_PORT: String(API_PORT),
        MAIL_TRANSPORT: 'console', // emails go to e2e/.logs/api.log
        PUBLIC_WEB_URL_TEMPLATE: `http://{subdomain}.localhost:${WEB_PORT}`,
        STORAGE_DIR: join(root, 'e2e', '.logs', 'storage'),
      }),
      start('web', `pnpm --filter @ezitrd/web exec next start --port ${WEB_PORT}`, webEnv),
    );
    await waitFor(`http://127.0.0.1:${API_PORT}/health`, 60_000);
    await waitFor(`http://127.0.0.1:${WEB_PORT}/login`, 60_000);

    for (const t of created.tenants) {
      const status = await postToTenant(t.subdomain, '/api/auth/accept-invite', {
        token: t.inviteToken,
        password: PASSWORD,
      });
      if (status !== 200) throw new Error(`accept-invite for ${t.subdomain} returned ${status}`);
    }
    const state: E2eState = {
      database: created.database,
      tenants: created.tenants.map((t) => ({
        subdomain: t.subdomain,
        email: 'owner@example.com',
        password: PASSWORD,
      })),
    };
    writeFileSync(join(root, 'e2e', '.state.json'), JSON.stringify(state, null, 2));
  } catch (e) {
    await teardown();
    throw e;
  }
  return teardown;
}
