# Plan: move the backend from Fastify into Next.js

Status: **APPROVED by the owner 2026-11-26** (he chose AletCloud's **free** app, 256 MiB, which two processes do not
fit). Replaces the Fastify part of D-61 (D-127). **All 5 steps done (sessions 17–20, 2026-11-26).** `output: 'standalone'` moves to the deploy (B2).

## Progress
- **Step 1 (done):** D-128 and D-129 recorded. New framework-free modules, test first, in `apps/api/src/http/` (now `packages/api/src/http/`)
  (they move with `git mv` in step 2): `router.ts`, `cookies.ts`, `body.ts` (`readBody`, `parseQuery`,
  `readUpload`), `rate-limit.ts`, `client.ts` (`requestHost`, `clientIp`), `headers.ts`; 59 unit tests. D-128 built
  (`config.ts` defaults 19 MiB / 2 passes, `auth/crypto.test.ts`). `apps/api/test/http.int.test.ts` (15 tests) pins
  today's HTTP behaviour (404 body for unknown path / wrong method / unknown host, bad JSON 400, prototype poisoning
  400, body > 256 KB 413, unknown content type 415, bodiless POST, logo 413 `FILE_TOO_LARGE` / wrong field 400,
  security headers, 429 with `Retry-After`); it passes on Fastify and must pass unchanged on `handle()`.
  `cache-control: no-store` added to the Fastify app already (the only new behaviour). Test helper `call()` gained
  `rawBody`.
- **Step 2 (done, session 18, 2026-11-26):** `git mv apps/api packages/api` (package name `@ezitrd/api` kept).
  `packages/api/src/http/handle.ts`: `createHandler(deps, { logger, routes })` returns `handle(Request) → Response`
  (health, Host-only tenant, router, per-route per-IP rate limit, 256 KB body, error mapping, security headers,
  one pino "request completed" line with `tenant_id`, no headers/bodies logged). `route.ts`: `runRoute()` replaces
  `registerRoutes()`, same steps; `Ctx` has `headers`, `cookie()`, `status()`, `header()`, `setCookie()`,
  `clearCookie()` instead of `req`/`reply`; `ctx.ip` may be null (no trusted proxy). Status/headers/cookies set
  before an error are still sent (a cleared refresh cookie on a 401). `app.ts` deleted; `fastify` and the three
  `@fastify/*` packages removed (nothing imported them any more); `pino` 10.4.0 added directly. Config:
  `TRUSTED_PROXY_HOPS` (default 0) and `TRUST_FORWARDED_HOST` (default false) replace `TRUSTED_PROXIES`.
  Test helper `call()` builds a `Request` and returns the same response shape; tests unchanged except the D-129
  Host tests (X-Forwarded-Host always ignored; read only with `TRUST_FORWARDED_HOST`), two logo uploads via `call()`,
  and two new HTTP tests (spoofed X-Forwarded-For does not dodge the rate limit; `/health`).
  **Temporary:** `packages/api/src/server.ts` is now a small `node:http` adapter around `handle()` so `pnpm dev` and
  the browser tests keep working behind Next's `/api` rewrite until step 3; it alone still reads `TRUSTED_PROXIES`
  (it sees the TCP peer). Delete it in step 3.
  Result: 1,267 tests, lint, typecheck and 41/41 browser tests pass locally (PG18).
- **Step 3 (done, session 19, 2026-11-26):** as in the notes below, with these details: the web wiring file is
  `apps/web/src/server/api.ts` (imports `server-only`; the route files import it, and `lint:tenancy` allows only
  it to import `@ezitrd/api|db|stock-engine`), so `packages/api` itself does not import `server-only` (it would
  throw in Vitest and the CLI). `packages/api/src/runtime.ts` `liveHandler()`: pool, mailer, storage, logger once
  per process on `globalThis`; the handler is rebuilt with the module so dev edits apply. `STORAGE_DIR` is now
  resolved from the repo root (it depended on the start folder). Checked in Next's source: it sets
  `X-Forwarded-For` to the TCP peer only when the header is absent and never appends, so D-129's hop rule is right
  (0 hops: header ignored). Browser tests: one server, `e2e/.logs/app.log`; `e2e/server.e2e.ts` (3) goes through
  the real route files. Step 4 also done except the heap cap: 44/44 browser tests, lint, typecheck locally;
  CI env updated. **Memory (full browser suite, one process, Windows working set): peak 191 MB, median 129 MB;
  private bytes peak 229 MB.** Under the ~200 MB goal but close: keep the Pro app (512 MiB) as the fallback, add
  `--max-old-space-size` and `output: 'standalone'` with the deploy (B2).
- **Steps 4 and 5 (done, session 20, 2026-11-26):** `pnpm dev` checked in a real browser with Mailpit (invite email, password, sign-in, pages, an invite sent from inside Next.js). Heap cap D-130 in the web `start` script (`--max-old-space-size=128`; port from `PORT`); the browser tests start the server through it. 44/44 under the cap; working set peak 152 MB (was 191), median 138; live heap ≈ 50 MB. Docs 02, 05 §2–§3, 07 B1/B2, hosting report and CLAUDE.md updated.
- **Notes for step 3 (kept for reference):** catch-all `apps/web/src/app/api/[...path]/route.ts` + `/health` calling one `createHandler()`
  kept on `globalThis`; `serverExternalPackages: ['argon2', 'sharp', 'pino']`; remove the rewrite in
  `next.config.ts` and `API_INTERNAL_URL`; `TRUSTED_PROXIES` out of `.env.example`, `.env` and `ci.yml`;
  delete `server.ts` and the `dev`/`start` scripts of `@ezitrd/api`; root `pnpm dev` = web only;
  `e2e/global-setup.ts` starts one server; `lint:tenancy` rule (only the two route files import `@ezitrd/api`);
  `server-only` import in `packages/api`.

## Why
One program instead of two, so it can fit AletCloud's free app (256 MiB, 0.25 CPU). Measured 2026-11-25 with two
processes: peak 273 MB (docs/reports/hosting-aletcloud.md). Users see no difference.

## Memory target (free app, 256 MiB)
Goal: peak **under ~200 MB** during the full browser suite, leaving room for a few people working at once (ESTIMATED).
Besides removing the second process:
- **Argon2id cost to the OWASP setting (19 MiB, 2 passes)** instead of the library default (64 MiB, 3 passes): today
  each sign-in in progress takes 64 MiB, two at once would use half the free app. Existing password hashes still work
  (the cost is stored in each hash). Decided by Claude as D-128 (config.ts said "ESTIMATED until measured").
- Next.js `output: 'standalone'` and a Node heap cap (`--max-old-space-size`) so the process stays inside the limit.
- If the measured peak is still too close to 256 MiB: switch to the Pro app (512 MiB, 360 ETB/month), a redeploy,
  billed by the minute. Also watch the free app's 0.25 CPU: sign-in and page loads will be slower than on a PC.

## What stays exactly as it is
- `packages/stock-engine`, `packages/db`, `packages/shared`, `db/migrations`: untouched.
- The 21 route files (`apps/api/src/routes/*.ts`): same URLs, same request/response bodies, same handlers. They are
  written against our own `route()` wrapper, not Fastify. Only `ctx.reply.code(…)` (≈22 places) and the cookie calls in
  `auth.ts` change wording.
- Everything the wrapper guarantees (`apps/api/src/http/route.ts`, docs/05): tenant from Host → read-only check →
  token → one `withTenant` transaction → user, session idle check, permission → zod validation → idempotency key →
  handler → COMMIT → reply → after-commit emails; stock retry; cross-tenant 404.
- The web screens: they already call `/api/...` on their own host. Nothing in `apps/web/src` changes except removing
  the forwarding rule.
- Database roles and RLS: the request path still connects as `ezitrd_app` only.

Only 3 files import Fastify today: `apps/api/src/app.ts`, `apps/api/src/http/route.ts`, `apps/api/src/routes/auth.ts`.

## Target shape
```
Browser ──► abc.ezitrd.com ──► one Next.js process
                                 ├─ screens (apps/web)
                                 └─ app/api/[...path]/route.ts ──► handle(request)  (packages/api, no framework)
                                                                      └─ same wrapper + same 21 route files
                                                                           └─ PostgreSQL as ezitrd_app
```
- `apps/api` becomes **`packages/api`**: a library (routes, auth, services, wrapper) with one entry
  `handle(request: Request, deps): Promise<Response>` built on the standard Web `Request`/`Response`. No HTTP listener,
  no Fastify. The `tenant:create` CLI moves with it.
- `apps/web/src/app/api/[...path]/route.ts` exports GET/POST/PATCH/PUT/DELETE that call `handle()`, with
  `runtime = 'nodejs'` and `dynamic = 'force-dynamic'` (never cached, never edge). `/health` the same way.
- One `deps` object per process (pool, mailer, storage, passwords), kept on `globalThis` so `next dev` hot reload does
  not open a new database pool each time.

## What Fastify does today, and what replaces it
| Fastify piece | Replacement (ours, small, tested) |
|---|---|
| Router (`app.route`) | Matcher over the existing route table (`/api/stores/:id` patterns). Unknown path → same 404 body as today. |
| `@fastify/cookie` | Read the `Cookie` header; write `Set-Cookie` with the same flags (httpOnly, Secure, SameSite=Lax, host-only). |
| `@fastify/multipart` (logo upload) | `request.formData()`, after refusing a `Content-Length` over the limit; file size checked again → 413 as today. |
| `@fastify/rate-limit` (6 auth routes, per IP) | In-memory fixed window per route + IP, same limits and the same 429 body / `Retry-After`. One process only, as today (docs/05 §3 already says so). |
| `bodyLimit` 256 KB, JSON parsing | Read the body with a size cap; bad JSON → 400 `BAD_REQUEST` as today. |
| Error handler (HttpError, StockError → 404/409/422/400, 429, 500) | Same mapping inside `handle()`. |
| pino logger with redaction, `tenant_id` on every line | pino used directly (it is what Fastify used): same redaction, one "request completed" line with tenant, status, time. |
| `trustProxy` → `request.hostname`, `request.ip` | See "Security: host and client IP" below. **This is the one real design change.** |
| `app.inject()` in tests | Tests call `handle(new Request(…))` directly. The helper keeps the same `call()` signature and returns the same shape (`statusCode`, `json()`, `body`, `cookies`), so the ≈4,200 lines of API tests do not change. |

## Security: host and client IP (decide in step 1, record as a decision)
Today the API sees the TCP peer address, so it can trust `X-Forwarded-Host` / `X-Forwarded-For` only from a listed
proxy (docs/05 §2). A Next.js route handler **does not see the TCP peer address**. So:
- **Tenant:** read the `Host` header only, never `X-Forwarded-Host` (Next serves the public directly, so Host is what
  the browser sent). If AletCloud's front proxy rewrites Host, an opt-in setting reads the forwarded host instead:
  **question for Alet** before turning it on.
- **Client IP** (rate limits, audit log, session records): taken from `X-Forwarded-For`, counting a configured number of
  trusted proxy hops from the right (`TRUSTED_PROXY_HOPS`, 1 behind Alet's proxy, 0 locally). A client can put anything
  in that header, but the entry our proxy appends is the one we read. **Question for Alet:** does the proxy append the
  real client IP to `X-Forwarded-For`? Until confirmed, per-IP rate limits behind Alet are not trusted
  (per-account limits from D-83 still apply).
- Tests: spoofed `X-Forwarded-Host` never changes the tenant; spoofed `X-Forwarded-For` entries left of the trusted
  hop are ignored by the rate limiter.

## Other risks and how they are handled
1. **A screen reads the database directly**, skipping the wrapper (tenant check, permissions). Rule: only
   `app/api/[...path]/route.ts` and `app/health` may import `@ezitrd/api` or `@ezitrd/db`; `lint:tenancy` enforces it, and
   `packages/api` imports `server-only` so it can never end up in browser code.
2. **Next.js caching or a future Next change** serves a stale or shared answer: `force-dynamic`, `no-store` on every
   API response, and a test that two tenants asking the same URL get their own data through the real route file.
3. **Secrets reaching the browser:** only `NEXT_PUBLIC_*` variables are sent to the browser; there are none with
   secrets. The lint check refuses a new `NEXT_PUBLIC_` variable whose name contains SECRET, PASSWORD, KEY or TOKEN.
4. **Native modules** (`argon2`, `sharp`): listed in `serverExternalPackages` so Next does not bundle them.
5. **After-commit emails** run after the response, as now. Fine on a long-running server (Alet App hosting, VPS); not
   on serverless hosting, which we do not use.
6. **Memory:** one process should be lower than today's 273 MB peak for two. Re-measured with the full browser
   suite at the end; Pro app (512 MiB) is the target.

## Steps (test first for the new pieces)
1. **Decision + new tests.** Record the owner decision (D-127, supersedes the Fastify part of D-61), the Argon2 cost
   (D-128, Claude) and the host/IP rule (D-129, Claude). Write failing tests for: router (match, 404, wrong method), cookies, body limit and
   bad JSON, multipart size, rate limiter (limits, `Retry-After`, hop counting), Host-only tenant, security headers.
2. **`handle()` in a framework-free core.** Move `apps/api` → `packages/api` (`git mv`, history kept). Replace the
   Fastify wrapper with `handle()`; give `Ctx` small methods (`status()`, `header()`, `setCookie()`, `cookie()`)
   instead of `req`/`reply`; update the ≈25 call sites. Switch the test helper to `handle()`.
   Gate: all existing tests (1,187) + the new ones pass; tenancy suite unchanged and green.
3. **Wire into Next.js.** Catch-all route + health route, `deps` singleton, `serverExternalPackages`, remove the
   `/api` rewrite, `lint:tenancy` rule, one test through the real route file. Remove `fastify` and the three
   `@fastify/*` packages.
4. **Dev, browser tests, CI.** `pnpm dev` = one process on :3000 (Mailpit as before). `e2e/global-setup.ts` starts
   one server on :3100. Gate: 41/41 browser tests, lint, typecheck locally (PG18); memory re-measured.
5. **Docs.** CLAUDE.md (stack, monorepo, commands, Status), docs/02 (D-127…D-129), docs/05 §2–§3 (host/IP rule,
   rate-limit store), docs/07 B2 (deploy is one Next.js app; `output: 'standalone'` for a smaller image),
   `docs/reports/hosting-aletcloud.md`. Then the owner approves the commit and push; CI on PG16 must be green.

**Size (ESTIMATED):** 2–3 sessions. Each step ends with everything green, so the work can stop safely between steps.

## Not part of this plan
The Alet Dockerfile and deploy steps (B2) come after; this plan only makes it one program. No change to screens,
routes, database, or the stock engine.

## Open for the owner / Alet
- Alet: does the App hosting proxy keep the browser's `Host` header, and does it append the client IP to
  `X-Forwarded-For`? (Asked before go-live, not before building.)
