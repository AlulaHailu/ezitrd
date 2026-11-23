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
| `pnpm test:e2e` | browser tests (Playwright, `e2e/*.e2e.ts`): throwaway DB + 2 tenants, builds web into `apps/web/.next-e2e`, own servers on :3100/:4100 (dev servers untouched), no Mailpit needed. `E2E_SKIP_BUILD=1` skips the build when web code is unchanged. Logs in `e2e/.logs/`, failures in `test-results/`. One-time: `pnpm exec playwright install chromium` |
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
- **Claude does the browser check, not the owner.** After building or changing screens, start Mailpit and `pnpm dev` and run the flows yourself (Chrome extension tool, or automated Playwright tests once added). Report what passed with evidence (screenshots, error text). Ask the owner only for what needs a human: whether screens look right and read well for the users.
- If a requirement is ambiguous, check `docs/08-open-questions.md`. If it is not there, ask the owner one specific question rather than guessing.
- **Owner delegates the work and the technical/product-detail decisions to Claude (2026-11-23).** Do not hand back work Claude can do itself (testing, browser checks, CI, docs, closing a phase). Decide PROPOSED technical and product-detail rules yourself, record them in `docs/02-decisions.md` as `DECIDED (Claude, …)` with the reason, and list them in the phase report so the owner can overrule later. **Still ask the owner** only for: every commit and push (rule above), legal/tax facts, prices/plans/money commitments to customers, anything destructive or irreversible, and changing a decision the owner made himself.
- Never invent legal/tax facts. Flag them as OPEN.
- Mark anything you estimate as **ESTIMATED** in docs and comments.
- When you change a decision, schema or rule, update the relevant doc in the same commit.

## Status
- Phase 0 (Design): complete. Spec, data model, mockups and this package delivered.
- `db/migrations/0000–0008` were applied in order to an empty PostgreSQL 16.15 and `db/tests/rls_smoke.sql` passed (isolation, fail-closed, composite FKs, immutable ledger, negative-stock CHECK, gapless numbering, privilege limits). That proved the database layer only (Phase 0). Still true after Phase 1: nothing is load-tested, nothing runs behind a pooler yet.
- Q18 resolved (2026-11-23): no negative-stock toggle in R1.
- **Phase 1 — Foundation: built; acceptance criteria pass in tests (sessions 1–2, 2026-11-23).** Monorepo + tooling, migration runner, 0009, `withTenant`, pools, tenant-by-Host, auth, permissions, users admin, audit, read-only status, branding + logo, `tenant:create` CLI, Next.js shell. 193 tests, lint and typecheck pass locally (PG18); CI green on PG16. Docs 05/08 and the migrations README updated in session 2. Report: `docs/reports/phase-1.md`.
- Session 2 also: Mailpit for dev email (D-85); Q9 decided (D-86, keep hidden); Q13 moved to Phase 3; D-83 auth parameters DECIDED with a strict **15-min idle timeout, no daily limit** (not built yet).
- **Session 3 (2026-11-23): D-83 idle timeout built, test first.** Migration 0010 (`user_session.last_activity_at`), `sid` (= refresh `family_id`) in the access token, server check on every signed-in request (401 `SESSION_IDLE`, session revoked + audited), `POST /api/auth/activity` heartbeat, refresh is not activity, refresh cookie is now a browser-session cookie (24 h row backstop, PROPOSED). Web: `IdleGuard` (1-min warning, cross-tab sync, heartbeat only after click/key/scroll/touch), `/login?reason=idle&next=…`. 217 tests, lint, typecheck and `next build` pass locally (PG18). Docs 05 §2 and D-83 updated. Not yet tried in a real browser.
- **Session 4 (2026-11-23): Phase 2 API built** (owner asked to start Phase 2 before the Phase 1 browser check). No migration needed: 0002 already had the tables. New routes: `stores.ts` (stores, units), `categories.ts` (tree + attributes), `items.ts` (attributes with inheritance and D-86 hiding, unit conversions, per-store reorder, group prices; `saveItem()` also used by import), `parties.ts` (vendors, customers, groups), `tax.ts` (rates + `PATCH /api/settings/tax`; `/api/me` returns `taxEnabled`), `import.ts` (CSV, all-or-nothing with savepoints). Shared: `catalog.ts` (zod), `csv.ts` (small parser). The generated tenancy suite now covers every new route, every foreign-key reference in bodies, list leaks with search, and import by name. 507 tests, lint and typecheck pass locally (PG18); CI not run yet. New PROPOSED decisions D-87…D-91, Q21 added. **Web screens for Phase 2 are not built.**
- **Session 5 (2026-11-23): Phase 2 web screens built** on the existing API: `/items` (tree, item list, category panel with "Defined in" and attribute editor), `/items/new` + `/items/<id>` (item form; tax field only when tax is on; reorder/group prices only with `stores.view` / `customers.view`), `/vendors`, `/customers` (+ groups), `/stores` (stores + units), Settings → Tax section, `/import` (check → errors per line → import). Nav entries by permission. Helpers: `apps/web/src/lib/ui.tsx`, `lib/categories.ts`. `IMPORT_COLUMNS`/`IMPORT_MAX_ROWS` moved to `packages/shared/src/catalog.ts`. 507 tests, lint, typecheck, `next build` pass locally (PG18). **Not tried in a browser. Sessions 4–5 are uncommitted.** Report with a step-by-step browser check: `docs/reports/phase-2.md`.
- **2026-11-23, after session 5:** owner looked at the Phase 1 and Phase 2 screens in a browser: "the screens are OK". Owner decided Claude does browser checks from now on (see Working agreements).
- **Session 5, continued: Playwright added** (owner approved). `playwright.config.ts`, `e2e/global-setup.ts`, `e2e/support/{db,helpers}.ts`, `e2e/catalog.e2e.ts`: 5 tests pass locally (sign-in, tenant isolation, Electronics > Mobile > Screen with "Defined in", item move away/back keeps hidden values, cross-tenant item URL refused, tax fields only while tax is on). The tests found 2 real bugs, both fixed: (a) Items page: a slow reply for a category already left replaced the selected one, so a new category could land under the wrong parent (now only the latest request updates the screen); (b) item form sent empty values for attributes hidden by D-86 on a move back, erasing them / failing "Required" (now an update sends only attributes the user changed). `next.config.ts` reads `NEXT_DIST_DIR`; ESLint ignores Playwright output. Not in CI yet. Everything since session 4 is still uncommitted.
- **Session 5, end: Phase 2 closed locally.** `e2e/parties.e2e.ts` added (stores + units, import with a bad row then success, customer group + customer + group price, vendor deactivate / show inactive): 9/9 browser tests pass. CI now runs `pnpm test:e2e` (Chromium installed in the job; report uploaded on failure). D-87…D-91 marked DECIDED (Claude, owner delegated). New working agreement: Claude decides technical/product details and does not hand back work it can do. Report: `docs/reports/phase-2.md`. **Still uncommitted; the CI run on PG16 happens after the owner approves the commit and push.**
- **Session 6 (2026-11-23): Phase 3 started — `packages/stock-engine` built test first.** Migration 0011 (`line_no` on line tables, `purchase_additional_cost_line` for manual splits, nullable purchase-return credit, `idempotency_key`). Engine: `postPurchase` (FX, additional costs by value/qty/manual, PO progress, payment at purchase), `closePurchaseOrder`, `postSale` (stock part only, D-99), `dispatchTransfer`/`receiveTransfer`/`cancelTransfer`, `postAdjustment` (incl. opening), `postPurchaseReturn`, `withStockRetry`, `inTransitValue`. Writes go only through `ledger.ts` (`applyMovement`, `createBatch`). Tests: T1–T7, T9–T14 on real Postgres, T6 concurrency (forced overlap + free race), property test (3 seeds × 120 random ops; invariants I1, I2, I4, I5, I10, movement cost = batch cost, child batches keep age). Seed fixture batch renamed `SEED-0001` (it collided with engine numbering). D-92…D-99 DECIDED (Claude); Q6, Q8 closed. 533 tests, lint, typecheck pass locally (PG18). Committed and pushed in session 7 (commit 89eaf9f).
- **Session 7 (2026-11-23): Phase 3 API built.** Owner approved; session 6 committed and all 6 commits pushed. CI on PG16: everything passed, including 9/9 browser tests; only the Linux e2e teardown crashed (`kill ESRCH`). Fixed in `e2e/global-setup.ts` (`detached` + try/catch; that change was already in the working copy). New routes: `purchase-orders.ts` (draft/sent, edit, send, cancel, close short), `purchases.ts` (draft with lines + additional costs + manual split, post with optional payment, discard), `transfers.ts` (draft, dispatch, receive, cancel), `adjustments.ts` (incl. opening, post, discard), `purchase-returns.ts` (batch defaults from the purchase line, post, discard), `stock.ts` (on hand, open batches, movement ledger, valuation + in-transit, Settings → Stock). Route wrapper: `stock: true` retries the whole transaction (`withStockRetry`); `Idempotency-Key` on every signed-in POST (stored in the same transaction; a concurrent duplicate replays). `StockError` → 404/409/422/400 in `app.ts`. Helpers in `services/documents.ts`; zod in `packages/shared/src/stock.ts`. Migration 0012 (discarded drafts have no number; numbers can never change). D-100…D-102 DECIDED (Claude). Tenancy suite covers every new route, all body FKs (19 new cases), stock views filtered by B ids, valuation, and idempotency keys across tenants. 844 tests, lint, typecheck pass locally (PG18). Committed and pushed (1333b6a).
- **Session 8 (2026-11-23): Phase 3 web screens built.** Session 7 was already committed and pushed (1333b6a). New: `/purchase-orders` (+ `/new`, `/<id>`: edit while draft/sent, send, cancel, close short, "Receive goods"), `/purchases` (lines, FX, additional costs by value/qty/manual split, payment at posting, posted view with landed cost and batches, "Return goods"), `/transfers` (on hand in source, dispatch, receive, cancel), `/adjustments` (incl. opening stock, batch choice for decreases), `/purchase-returns` (from a purchase or free, batch per line, default credit), `/stock` (on hand per store, batches + movement ledger per item, valuation + in transit), Settings → Stock (`StockSection.tsx`). Shared helpers: `apps/web/src/lib/docs.tsx` (pickers, `DocListPage`, `useDocFlow` save→post→navigate, carried-over message). `api.ts` sends `Idempotency-Key` on every signed-in POST. Nav entries by permission. D-103…D-105 DECIDED (Claude). `e2e/stock.e2e.ts`: 8 browser tests (PO → partial receipt with freight + payment → landed 884.0000 / 124.8000 → close short; transfer; adjustment and a refused negative one; return; stock page; settings; tenant B refused). `signIn` helper waits out the 10/min login limit once (the suite now signs in 11 times). Lint, typecheck, 17/17 e2e pass locally (PG18). Prettier (project config) also re-wrapped lines in `e2e/catalog.e2e.ts`, `e2e/parties.e2e.ts`, `e2e/global-setup.ts` (formatting only). Committed and pushed (75431e8).
- **Session 9 (2026-11-23): rest of Phase 3 built.** Session 8 was already committed and pushed (75431e8, CI green on PG16). Cancelling **posted** purchases, adjustments and purchase returns, test first: migration 0013 (reversal rows may carry the opposite sign of their type; `cancelled_at/by`, `cancel_reason` on purchase, purchase_return, stock_adjustment, sale, sales_return), `packages/stock-engine/src/cancel.ts` (`cancelPurchase`, `cancelAdjustment`, `cancelPurchaseReturn`; refused with 409 `stock_used` / `has_payment`; PO quantities and status roll back via the now-exported `refreshOrderStatus`), `POST /api/{purchases,adjustments,purchase-returns}/:id/cancel` (reason required; `purchases.cancel` / `stock.adjust`), web `CancelPosted` + `CancelledNote` in `lib/docs.tsx` on the three posted views. Random cancels added to the property test. Q13 closed: own Ethiopian calendar converter `packages/shared/src/ethiopic.ts` (D-109), not wired to screens. D-106…D-109 DECIDED (Claude). 891 tests + 18/18 browser tests, lint, typecheck pass locally (PG18). Report: `docs/reports/phase-3.md`. Committed and pushed (2f5e98a).
- **Session 10 (2026-11-23/24): Ethiopian dates on screens + Phase 1 browser tests.** Session 9 was already committed and pushed (2f5e98a). Settings → Preferences "Calendar for dates" (`GET/PATCH /api/settings/preferences`, `settings.manage`, audited); sign-in / refresh payload and `/api/me` carry `calendar` (D-110, per tenant). Web: `apps/web/src/lib/dates.tsx` (`DateText`, `DateInput`, `fmtDate`, `fmtDateTime`) now used for every date shown or entered (Phase 3 documents, lists, stock page, users' last sign-in, cancelled notes, Settings → Stock, item date attributes). Ethiopian entry = day / month / year lists with the Gregorian equivalent under them; Pagume 6 only in leap years (day moves to 5 when the year changes). `e2e/dates.e2e.ts` (4 tests, incl. Pagume 6 2015 → stored 2023-09-11). `e2e/auth.e2e.ts` (3 tests): invite a Sales user → accept → limited menus / No access; forgot → reset → other devices signed out, old password refused; idle warning, "Stay signed in", sign-out after 15 min (Playwright clock + `e2e/support/sql.ts` ages the server session). Helpers: `signInAs`, `emailLink` (reads e2e/.logs/api.log). Fixed a flaky locator: `getByRole('alert')` also matched Next's empty route announcer. 907 tests + 25 browser tests, lint, typecheck pass locally (PG18). **Uncommitted.**
- **Next session:**
  1. Ask the owner to approve the commit of session 10 (and, separately, the push); then check CI on PG16.
  2. Phase 4 (selling & money), test first: sales (cash/credit, stock part already in the engine: `postSale`, D-99), sales returns, payments in/out with allocation, **payment void** (unblocks cancelling paid purchases, D-107), receivables/payables counting posted documents only (D-108), credit limit check. Use `DateInput`/`DateText` for every new date.
  3. Known, not fixed (pre-existing, low risk): two tabs refreshing at the very same moment can trip refresh-reuse detection and sign both out. Cosmetic: rates and unit prices show all stored decimals (100.000000, 8.5000).
