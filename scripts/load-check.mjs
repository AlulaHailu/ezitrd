// B6 load check: N simulated users per tenant use the app at the same time; prints response times and errors.
// Measured, not promised: write the numbers into docs/ops/load-check.md with the server size and date.
//
// node scripts/load-check.mjs --url https://ezitrd.com --tenants loadtest --email a@b.c --password '...' \
//      [--users 5] [--seconds 60] [--think-ms 1000] [--write] [--insight]
//
//   --url       where the server listens (scheme + host + port). The tenant goes in the Host header as
//               <tenant>.<host>, so --url http://127.0.0.1:3000 works locally with BASE_DOMAIN=localhost
//               (use --base-domain to name it when --url is an IP).
//   --tenants   comma-separated subdomains; every tenant gets --users users, all signing in as --email.
//   --write     also posts a cash sale of 1 unit of an item that has stock every 5th step (changes stock and money:
//               use a tenant made for the test, never a real business).
//   --insight   also open the dashboard, the reminder count and the three reports (fast movers, ABC, slow stock)
//               every step (Phase 5).
//
// Each simulated user signs in once, then repeats: open the item list, stock on hand, sales list, receivables,
// one item, /api/me; waits --think-ms between steps (a person reading the screen).
import http from 'node:http';
import https from 'node:https';
import { parseArgs } from 'node:util';

const { values: a } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:3000' },
    'base-domain': { type: 'string' },
    tenants: { type: 'string' },
    email: { type: 'string' },
    password: { type: 'string' },
    users: { type: 'string', default: '5' },
    seconds: { type: 'string', default: '60' },
    'think-ms': { type: 'string', default: '1000' },
    write: { type: 'boolean', default: false },
    insight: { type: 'boolean', default: false },
  },
});
if (!a.tenants || !a.email || !a.password) {
  console.error('usage: node scripts/load-check.mjs --url <url> --tenants a,b --email <e> --password <p> [--users 5] [--seconds 60] [--write]');
  process.exit(1);
}
const base = new URL(a.url);
const baseDomain = a['base-domain'] ?? (/^[\d.]+$/.test(base.hostname) ? 'localhost' : base.hostname);
const users = Number(a.users);
const until = Date.now() + Number(a.seconds) * 1000;
const think = Number(a['think-ms']);
const today = new Date().toISOString().slice(0, 10);

/** name -> list of durations (ms); errors by "name status". */
const times = new Map();
const errors = new Map();
const record = (name, ms) => (times.get(name) ?? times.set(name, []).get(name)).push(ms);
const fail = (key) => errors.set(key, (errors.get(key) ?? 0) + 1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One request with the tenant in the Host header (fetch ignores a Host header, so node:http / node:https). */
function send(method, path, headers, body) {
  const lib = base.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      { hostname: base.hostname, port: base.port || undefined, path, method, headers, servername: headers.host.split(':')[0] },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, retryAfter: Number(res.headers['retry-after'] ?? 0), text }));
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

async function call(tenant, name, method, path, { token, body, idem, wait429 } = {}) {
  const headers = { host: `${tenant}.${baseDomain}${base.port ? `:${base.port}` : ''}` };
  if (token) headers.authorization = `Bearer ${token}`;
  const data = body ? JSON.stringify(body) : undefined;
  if (data) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = Buffer.byteLength(data);
  }
  if (idem) headers['idempotency-key'] = crypto.randomUUID();
  const t0 = performance.now();
  let res;
  try {
    res = await send(method, path, headers, data);
  } catch (e) {
    fail(`${name} network: ${e.code ?? e.message}`);
    return null;
  }
  // A 429 the caller waits out (sign-in limit, 10 per minute per IP) is not an error and not a timed request.
  if (res.status === 429 && wait429) return { status: 429, retryAfter: res.retryAfter, json: null };
  record(name, performance.now() - t0);
  if (res.status >= 400) {
    fail(`${name} ${res.status}`);
    return { status: res.status, retryAfter: res.retryAfter, json: null };
  }
  return { status: res.status, json: res.text ? JSON.parse(res.text) : null };
}

const list = (j) => j?.rows ?? j?.items ?? j?.customers ?? j?.sales ?? [];

async function signIn(tenant) {
  for (let i = 0; i < 20; i++) {
    const r = await call(tenant, 'sign in', 'POST', '/api/auth/login', {
      body: { email: a.email, password: a.password },
      wait429: true,
    });
    if (r?.status === 200) return r.json.accessToken;
    if (r?.status === 429) await sleep((r.retryAfter || 5) * 1000); // 10 sign-ins per minute per IP
    else throw new Error(`sign-in on ${tenant} failed: ${r?.status}`);
  }
  throw new Error(`sign-in on ${tenant}: still rate limited`);
}

async function user(tenant, n) {
  await sleep(n * 200); // people do not all arrive in the same millisecond
  const token = await signIn(tenant);
  const o = { token };
  let step = 0;
  while (Date.now() < until) {
    step++;
    const items = await call(tenant, 'item list', 'GET', '/api/items?limit=50', o);
    await sleep(think);
    const onHand = await call(tenant, 'stock on hand', 'GET', '/api/stock/on-hand?limit=50', o);
    await sleep(think);
    await call(tenant, 'sales list', 'GET', '/api/sales?limit=50', o);
    await sleep(think);
    await call(tenant, 'receivables', 'GET', '/api/receivables', o);
    await sleep(think);
    const first = list(items?.json)[0];
    if (first) await call(tenant, 'one item', 'GET', `/api/items/${first.id}`, o);
    await call(tenant, 'me', 'GET', '/api/me', o);
    await sleep(think);
    if (a.insight) {
      await call(tenant, 'dashboard', 'GET', '/api/dashboard', o);
      await call(tenant, 'reminder count', 'GET', '/api/notifications/count', o);
      await sleep(think);
      await call(tenant, 'fast movers', 'GET', '/api/reports/fast-movers', o);
      await sleep(think);
      await call(tenant, 'abc', 'GET', '/api/reports/abc', o);
      await sleep(think);
      await call(tenant, 'slow stock', 'GET', '/api/reports/slow-stock', o);
      await sleep(think);
    }
    if (a.write && step % 5 === 0) {
      const row = list(onHand?.json).find((r) => Number(r.qty) >= 1);
      const customers = await call(tenant, 'customer list', 'GET', '/api/customers?limit=1', o);
      const customer = list(customers?.json)[0];
      if (row && customer) {
        const draft = await call(tenant, 'sale draft', 'POST', '/api/sales', {
          ...o,
          idem: true,
          body: {
            customerId: customer.id,
            storeId: row.store.id,
            saleDate: today,
            paymentType: 'cash',
            lines: [{ itemId: row.item.id, qty: '1' }],
          },
        });
        const saleId = draft?.json?.sale?.id;
        if (saleId) await call(tenant, 'sale post', 'POST', `/api/sales/${saleId}/post`, { ...o, idem: true, body: {} });
      }
    }
  }
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
const started = Date.now();
const tenants = a.tenants.split(',').map((s) => s.trim()).filter(Boolean);
const results = await Promise.allSettled(tenants.flatMap((t) => Array.from({ length: users }, (_, i) => user(t, i))));
for (const r of results) if (r.status === 'rejected') fail(`user stopped: ${r.reason.message}`);

const secs = (Date.now() - started) / 1000;
const total = [...times.values()].reduce((s, v) => s + v.length, 0);
console.log(`\nLoad check ${new Date().toISOString()}  ${a.url}  tenants=${tenants.join(',')}  users/tenant=${users}  ` +
  `think=${think} ms  write=${a.write}  insight=${a.insight}  ran ${secs.toFixed(0)} s, ${total} requests (${(total / secs).toFixed(1)}/s)`);
console.log('request'.padEnd(16), 'count'.padStart(6), 'median'.padStart(8), 'p95'.padStart(8), 'max'.padStart(8), '(ms)');
for (const [name, v] of [...times.entries()].sort()) {
  const s = [...v].sort((x, y) => x - y);
  console.log(name.padEnd(16), String(s.length).padStart(6), pct(s, 50).toFixed(0).padStart(8),
    pct(s, 95).toFixed(0).padStart(8), s[s.length - 1].toFixed(0).padStart(8));
}
if (errors.size) {
  console.log('\nerrors:');
  for (const [k, n] of errors) console.log(`  ${n} x ${k}`);
} else console.log('\nerrors: none');
process.exitCode = errors.size ? 1 : 0;
