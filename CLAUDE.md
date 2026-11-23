# EziTrd — Claude Code project memory

EziTrd is a **multi-tenant web system for small and mid-size trading businesses** (wholesalers/importers first), built for Ethiopia. Each tenant gets its own subdomain (`abc.ezitrd.com`), company name, logo and brand colour. Core job: purchases → FIFO batch inventory across stores → sales (cash/credit) → receivables/payables → dashboard, reminders and trend analytics.

Owner: Alula (Addis Ababa). He is a non-specialist who uses AI for coding. Be direct. Say plainly when something is wrong, risky or estimated. Do not pad.

## Read first (in this order)
1. `docs/02-decisions.md` — what is decided / proposed / open. **Do not contradict DECIDED items. Ask before changing them.**
2. `docs/05-security-multitenancy.md` — tenant isolation rules. Highest-risk part of the product.
3. `docs/04-stock-engine.md` — FIFO and cost rules, with worked examples that become tests.
4. `docs/03-data-model.md` and `db/migrations/*.sql` — schema (a starting point, see "Status").
5. `docs/01-product-brief.md`, `docs/06-screens.md`, `docs/07-roadmap.md`, `docs/08-open-questions.md`.
6. `docs/reference/EziTrd_Design_Specification_v0.1.docx` — the full narrative spec (22 pages). The markdown files are the working copy; if they disagree, the markdown wins and the DOCX is stale.
7. `docs/mockups-source/*.dc.html` — 10 screen mockups (design-canvas source, not production code). Use for layout and sample data only.

## Non-negotiable rules
**Tenancy**
- Every tenant-owned table has `tenant_id uuid NOT NULL` and a RLS policy. A migration that adds a table without both is rejected (run `SELECT assert_rls_coverage();` after every migration in CI).
- The API connects as `ezitrd_app` (NOBYPASSRLS, not table owner). Never connect the request path as the owner or as `ezitrd_platform`.
- Every request runs inside a transaction that first executes `SELECT set_config('app.tenant_id', $1, true)`. Use the single `withTenant(tenantId, fn)` helper. Never set it on a pooled connection outside a transaction.
- Also filter by `tenant_id` in application queries (defence in depth). Tenant id comes from the verified session, **never** from request body/params/headers the client controls.
- Cross-tenant access returns **404**, not 403.
- Ship cross-tenant tests with Phase 1 and keep them green: tenant A can never read, update, delete or reference tenant B rows (including via foreign keys, search, exports, file URLs, background jobs).

**Money and quantities**
- Never use JS `number`/floats for money or quantity. Use `decimal.js` in TS, `numeric` in Postgres, strings over the wire.
- Precision: quantity `numeric(18,3)`, money `numeric(18,2)`, unit cost `numeric(18,4)`. Base currency ETB.
- Rounding: half-up at 2 dp for money; allocations use largest-remainder so parts sum exactly to the total.

**Stock**
- Stock changes **only** through `packages/stock-engine` functions, inside one DB transaction, which write `stock_movement` rows (append-only) and update `stock_balance`. No other code path may touch `stock_balance`, `batch` or `stock_movement`.
- `batch` and `stock_movement` are immutable (DB trigger + revoked UPDATE/DELETE). Corrections are new reversing movements.
- Costing is FIFO by `batch.received_date`, then `created_at`, then `id`. Cost is **not** an item attribute; it is derived from batches (landed cost).
- Lock `stock_balance` rows `FOR UPDATE` in a fixed order (`received_date, created_at, id`) to avoid deadlocks.
- Negative stock is blocked in R1. Orders have no stock effect; only a posted purchase (receipt) increases vendor stock.

**Tax**
- Tax is **off by default** (`tenant.tax_enabled = false`). When off, no tax lines, columns or UI. Rates live in `tax_rate` rows the tenant creates. **Never hardcode a rate.**
- E-invoice (ERCA/Ministry of Revenue Electronic Invoice Registration System) is deferred but hooks exist: gapless numbering, cancel only by credit/debit note, nullable `irn`, `qr_payload`, `einvoice_status`.

**Security basics**
- Argon2id for passwords; short-lived access token + rotating refresh token; rate-limit login/signup/reset; email verification before trial starts.
- Permission checks on the server for every endpoint (`requirePermission('sales.create')`). UI hiding is cosmetic.
- Audit log every create/update/delete/post/cancel with actor, before/after, ip.
- Uploaded logos: validate type/size, re-encode, store under `tenants/<tenant_id>/…`, serve via signed or tenant-checked route.
- UUID primary keys everywhere. No sequential ids exposed.

## Stack
TypeScript end to end. Next.js (web) + Node API (Fastify) + PostgreSQL 16 (15 minimum: views use `security_invoker`). Vitest + Testcontainers (real Postgres in tests — RLS must be tested against a real database, never mocked). zod for validation, shared between web and API.

**Proposed monorepo (confirm in Phase 1, then treat as fixed):**
```
apps/web            Next.js UI
apps/api            Fastify API (routes, auth, permissions)
packages/stock-engine   pure TS FIFO/costing logic + tests (no HTTP, no UI)
packages/db         SQL migrations runner + typed query layer (Kysely-style)
packages/shared     zod schemas, permission keys, types, money helpers
db/migrations       plain SQL, forward-only, numbered
```

## Commands
Setup once: `corepack enable`, copy `.env.example` to `.env` and fill it in (PG superuser password, role passwords, JWT secret).

Dev email (D-85): before `pnpm dev`, start Mailpit in a second terminal: `& "$HOME\tools\mailpit\mailpit.exe" --listen 127.0.0.1:8025 --smtp 127.0.0.1:1025` (PowerShell; the two flags keep it local, otherwise anyone on your network can read the dev inbox). Read invite/reset emails at `http://localhost:8025`. If Mailpit is not running, the request still succeeds but the email is lost and the API log shows `after-commit task failed`. To go back to links in the console, set `MAIL_TRANSPORT=console` in `.env`.

| Command | What it does |
|---|---|
| `pnpm install` | install dependencies (pnpm 12, Node 24) |
| `pnpm db:bootstrap` | as superuser: create `PG_DATABASE`, run 0000 (roles), set role passwords from `.env`, create `ezitrd_meta` |
| `pnpm db:migrate` | as `ezitrd_migrator`: apply new `db/migrations/*.sql` in one transaction each, re-run seeds, `assert_rls_coverage()` |
| `pnpm db:lint` | `SELECT assert_rls_coverage();` |
| `pnpm db:types` | regenerate `packages/db/src/schema.ts` from the dev DB (CI fails if it is stale) |
| `pnpm test` | all tests (unit + int + tenancy); each DB project creates and drops a throwaway `ezitrd_test_*` database |
| `pnpm test:tenancy` | cross-tenant suite only (docs/05 §8) |
| `pnpm lint` | ESLint + `lint:tenancy` (platform pool, raw pools, stock-table writes, client tenant ids) |
| `pnpm typecheck` | `tsc` in every package (web runs `next typegen` first) |
| `pnpm dev` | API on 127.0.0.1:4000 + web on :3000; open `http://<subdomain>.localhost:3000` |
| `pnpm tenant:create --subdomain x --company "X PLC" --admin-email a@b.c [--admin-name "Name"]` | create a tenant (platform role) and invite its first Admin; dev prints the invite link (`MAIL_TRANSPORT=console`) |

Tests run on the local PostgreSQL 18 (no Docker on the owner's PC); CI (GitHub Actions, private repo `AlulaHailu/ezitrd`) runs everything on PostgreSQL 16.

## Working agreements
- **Never `git commit` or `git push` without the owner's explicit written consent for that specific commit or push.** An approved plan does not count. Show the files and the proposed message, then wait for a written yes; ask separately before pushing.
- Keep each Claude Code session under ~150k tokens. Near the limit, stop new work, update "Status" with a handoff, and ask for a new session.
- Work one roadmap phase at a time (`docs/07-roadmap.md`). Each phase ends with passing tests and a short update to `docs/02-decisions.md` and this file.
- Write the test first for stock-engine and tenancy code. The worked examples in `docs/04-stock-engine.md` are the first test cases.
- Prefer boring, explicit code. No clever abstractions the owner cannot read later.
- If a requirement is ambiguous, check `docs/08-open-questions.md`. If it is not there, ask the owner one specific question rather than guessing.
- Never invent legal/tax facts. Flag them as OPEN.
- Mark anything you estimate as **ESTIMATED** in docs and comments.
- When you change a decision, schema or rule, update the relevant doc in the same commit.

## Status
- Phase 0 (Design): complete. Spec, data model, mockups and this package delivered.
- `db/migrations/0000–0008` were applied in order to an empty PostgreSQL 16.15 and `db/tests/rls_smoke.sql` passed (isolation, fail-closed, composite FKs, immutable ledger, negative-stock CHECK, gapless numbering, privilege limits). That proved the database layer only (Phase 0). Still true after Phase 1: nothing is load-tested, nothing runs behind a pooler yet.
- Q18 resolved (2026-11-23): no negative-stock toggle in R1.
- **Phase 1 — Foundation: built; acceptance criteria pass in tests (sessions 1–2, 2026-11-23).** Monorepo + tooling, migration runner, 0009, `withTenant`, pools, tenant-by-Host, auth, permissions, users admin, audit, read-only status, branding + logo, `tenant:create` CLI, Next.js shell. 193 tests, lint and typecheck pass locally (PG18); CI green on PG16. Docs 05/08 and the migrations README updated in session 2. Report: `docs/reports/phase-1.md`.
- Session 2 also: Mailpit for dev email (D-85); Q9 decided (D-86, keep hidden); Q13 moved to Phase 3; D-83 auth parameters DECIDED with a strict **15-min idle timeout, no daily limit** (not built yet).
- **Phase 1 is not closed yet. Next session:**
  1. **Build the idle timeout (D-83), test first.** Plan (confirm details with the owner only if something blocks):
     - Migration `0010`: `user_session.last_activity_at timestamptz NOT NULL DEFAULT now()`. Run `pnpm db:types` after.
     - Add the session id (`sid`) to the access-token JWT. On every signed-in request, load the session (already loading the user) and return 401 `SESSION_IDLE` if `now() - last_activity_at > 15 min` or the session is revoked; revoke it at that point.
     - Activity = any signed-in API request made because of the user, plus `POST /api/auth/activity` (heartbeat the web app sends at most once a minute, **only** after real input: click/key/scroll/touch). `/api/auth/refresh` alone must NOT count as activity, so a tab left open cannot keep itself alive. Throttle the `last_activity_at` UPDATE to once per minute per session.
     - Refresh: refuse when idle > 15 min. Refresh cookie becomes a browser-session cookie (drop `maxAge`); keep a server-side `expires_at` only as a technical backstop. Remove `refreshTokenTtlDays` (14).
     - Web: 1-min warning box at 14 min idle ("You will be signed out in 60 seconds. [Stay signed in]"); at 15 min, or on any 401 `SESSION_IDLE`, go to `/login?reason=idle&next=<page>` with the message "You were signed out after 15 minutes of inactivity"; return to `next` after sign-in (same-origin paths only). Sync across tabs (activity in one tab keeps the others alive) with `BroadcastChannel` or `storage` events.
     - Tests: idle 15 min → 401 + session revoked (use a DB clock shift, not real waiting); refresh-only traffic does not extend; heartbeat does; cross-tenant: tenant A's session id is never accepted on B's host; add the new route to the route table (generated tenancy/role tests pick it up).
     - Update `docs/05` table ("Not built yet" → built) and D-83 in `docs/02`.
  2. Owner tries the UI in a real browser: start Mailpit (see "Dev email" above), `pnpm dev`, then `addis.localhost:3000` / `harar.localhost:3000` (tenants in `ezitrd_dev`, admin `owner@example.com`; use "Forgot password?" and open the email at `localhost:8025`). Also check the idle sign-out. Fix what the owner finds.
  3. Mark Phase 1 closed in `docs/07-roadmap.md` and here, then start Phase 2 with the plan in `docs/reports/phase-1.md`.
