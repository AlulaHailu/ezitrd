// TEMPORARY standalone listener (step 2 of docs/plans/backend-into-nextjs.md). Removed in step 3, when Next.js
// calls handle() itself. Until then `pnpm dev` and the browser tests run the API here, behind Next's /api rewrite.
//
// Listens on 127.0.0.1 only, so in dev it is reachable only through the Next.js proxy. Because this listener
// DOES see the TCP peer, it keeps today's rule: X-Forwarded-Host / X-Forwarded-For are honoured only from a
// peer in TRUSTED_PROXIES (the Next.js server). It then hands handle() a request with the real Host and one
// X-Forwarded-For entry (the client), and handle() reads it with TRUSTED_PROXY_HOPS=1.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pino } from 'pino';
import { Passwords } from './auth/crypto';
import { loadConfig } from './config';
import { openAppDb } from './db';
import { createHandler } from './http/handle';
import { createMailer } from './services/mail';
import { LocalDiskStorage } from './services/storage';

const normalise = (ip: string) => ip.trim().replace(/^::ffff:/, '');
const trusted = new Set(
  (process.env.TRUSTED_PROXIES ?? '127.0.0.1,::1').split(',').map(normalise).filter(Boolean),
);

const log = pino();
const config = loadConfig({ TRUSTED_PROXY_HOPS: '1', TRUST_FORWARDED_HOST: 'false' });
const db = openAppDb(config);
const handle = createHandler(
  {
    config,
    db,
    mailer: createMailer(config),
    storage: new LocalDiskStorage(config.storageDir),
    passwords: new Passwords(config.argon2),
  },
  { logger: log },
);

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

function toRequest(req: IncomingMessage): Request {
  const peer = normalise(req.socket.remoteAddress ?? '');
  const fromProxy = trusted.has(peer);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || name === 'x-forwarded-for' || name === 'x-forwarded-host') continue;
    for (const v of Array.isArray(value) ? value : [value]) headers.append(name, v);
  }
  // Client = the right-most X-Forwarded-For entry that is not a trusted proxy (what Fastify's trustProxy did).
  let client = peer;
  const xffHeader = first(req.headers['x-forwarded-for']);
  if (fromProxy && xffHeader) {
    const chain = xffHeader.split(',').map(normalise).filter(Boolean);
    client = [...chain].reverse().find((ip) => !trusted.has(ip)) ?? chain[0] ?? peer;
  }
  const fwdHost = first(req.headers['x-forwarded-host']);
  if (fromProxy && fwdHost) headers.set('host', fwdHost.split(',').at(-1)!.trim());
  if (client) headers.set('x-forwarded-for', client);

  const method = req.method ?? 'GET';
  const hasBody = method !== 'GET' && method !== 'HEAD';
  return new Request(`http://${headers.get('host') ?? 'localhost'}${req.url ?? '/'}`, {
    method,
    headers,
    body: hasBody ? (Readable.toWeb(req) as ReadableStream<Uint8Array>) : undefined,
    // Required by Node's fetch for a streamed body.
    ...(hasBody ? { duplex: 'half' } : {}),
  } as RequestInit);
}

async function send(res: ServerResponse, out: Response): Promise<void> {
  const headers: Record<string, string | string[]> = {};
  out.headers.forEach((value, name) => {
    if (name !== 'set-cookie') headers[name] = value;
  });
  const cookies = out.headers.getSetCookie();
  if (cookies.length) headers['set-cookie'] = cookies;
  res.writeHead(out.status, headers);
  res.end(out.body ? Buffer.from(await out.arrayBuffer()) : undefined);
}

const server = createServer((req, res) => {
  void (async () => {
    try {
      await send(res, await handle(toRequest(req)));
    } catch (err) {
      // toRequest() failed (e.g. a malformed URL): handle() itself never throws.
      log.error({ err }, 'request could not be read');
      if (!res.headersSent) res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { code: 'BAD_REQUEST', message: 'Bad request' } }));
    }
  })();
});

server.listen(config.port, process.env.API_HOST ?? '127.0.0.1');

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    server.close(() => void db.destroy().then(() => process.exit(0)));
    server.closeAllConnections();
  });
}
