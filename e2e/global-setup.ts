// Playwright global setup: everything the browser tests need, isolated from the developer's own work.
//   1. a throwaway ezitrd_test_* database with two tenants (e2e/support/db.ts)
//   2. a production build of the web app into apps/web/.next-e2e (skip with E2E_SKIP_BUILD=1 when unchanged)
//   3. one Next.js server on :3100 that serves the screens and the API (D-127; a dev server on :3000 keeps
//      running untouched)
//   4. each tenant's Admin accepts the invite (sets a password) through the real API
// The returned function stops the server and drops the database. Server log (incl. emails): e2e/.logs/app.log.
import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, openSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';

export const WEB_PORT = 3100;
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
        port: WEB_PORT,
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
    const buildEnv = { NEXT_DIST_DIR: '.next-e2e' };
    if (process.env.E2E_SKIP_BUILD !== '1') run('pnpm --filter @ezitrd/web exec next build', buildEnv);

    procs.push(
      // The real start script (with its Node heap cap), so the browser tests run under the same memory limit.
      start('app', 'pnpm --filter @ezitrd/web run start', {
        ...buildEnv,
        PORT: String(WEB_PORT),
        PG_DATABASE: created.database,
        MAIL_TRANSPORT: 'console', // emails go to e2e/.logs/app.log
        JOBS_INTERVAL_MINUTES: '0', // tests run the jobs themselves (e2e/support/jobs.ts), never on a timer
        PUBLIC_WEB_URL_TEMPLATE: `http://{subdomain}.localhost:${WEB_PORT}`,
        ALLOW_LOCAL_SETTINGS: 'true', // production build on localhost: http links, console mail (D-145)
        AMHARIC_UI: 'on', // D-149: the language switch is tested (e2e/language.e2e.ts); users start in English
      }),
    );
    await waitFor(`http://127.0.0.1:${WEB_PORT}/health`, 60_000);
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
