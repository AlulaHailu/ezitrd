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
None exist yet. Phase 1 creates them. Target names: `pnpm install`, `pnpm db:migrate`, `pnpm db:lint` (runs `assert_rls_coverage()`), `pnpm test`, `pnpm test:tenancy`, `pnpm dev`. Add them to this file the moment they exist.

## Working agreements
- Work one roadmap phase at a time (`docs/07-roadmap.md`). Each phase ends with passing tests and a short update to `docs/02-decisions.md` and this file.
- Write the test first for stock-engine and tenancy code. The worked examples in `docs/04-stock-engine.md` are the first test cases.
- Prefer boring, explicit code. No clever abstractions the owner cannot read later.
- If a requirement is ambiguous, check `docs/08-open-questions.md`. If it is not there, ask the owner one specific question rather than guessing.
- Never invent legal/tax facts. Flag them as OPEN.
- Mark anything you estimate as **ESTIMATED** in docs and comments.
- When you change a decision, schema or rule, update the relevant doc in the same commit.

## Status
- Phase 0 (Design): complete. Spec, data model, mockups and this package delivered.
- `db/migrations/0000–0008` were applied in order to an empty PostgreSQL 16.15 and `db/tests/rls_smoke.sql` passed (isolation, fail-closed, composite FKs, immutable ledger, negative-stock CHECK, gapless numbering, privilege limits). That proves the database layer only. **No application code exists, nothing is load-tested, nothing runs behind a pooler yet.** Expect fixes in Phase 1.
- Known conflict to resolve with the owner: the Settings mockup shows a "negative stock" toggle that the database design forbids (`docs/08-open-questions.md` Q18).
- Next: Phase 1 — Foundation. Use the first prompt in `docs/KICKOFF_PROMPTS.md`.
