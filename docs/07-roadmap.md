# 07 — Roadmap and acceptance criteria

Build in this order. Do not start a phase until the previous phase's acceptance criteria pass. **Durations are not given on purpose: I have no basis to estimate how fast you and Claude Code will move. Re-plan after Phase 1 using real pace.**

## Phase 0 — Design ✅
Spec, decisions, data model, mockups, hand-off package.

## Phase 1 — Foundation (tenancy, auth, RLS, audit)
**Build:** repo + tooling (pnpm workspace, TS strict, lint, Vitest, Testcontainers, CI); migration runner for `db/migrations`; `withTenant`; three DB pools (app, platform, migrator use only in deploy); tenant resolution via subdomain (replaced by D-152: tenant from the sign-in, one address); auth (Argon2id, access+refresh, lockout, password reset); roles/permissions middleware; users CRUD (Admin); audit logging; tenant branding (name/logo/colour) on login; tenant status middleware (read-only/closed); minimal Next.js shell with login and empty dashboard.
**Accept when:** every test in `05-security-multitenancy.md §8` that applies at this stage passes in CI; `db/tests/rls_smoke.sql` logic is reproduced as automated tests; `assert_rls_coverage()` runs in CI; a created tenant can log in (on its own subdomain until D-152; now on the one address) and cannot see another tenant's anything; two users with the same email in different tenants work; Admin can add a Sales user who is blocked from `/settings`.
**Decide before starting:** monorepo layout confirmation; hosting for dev (local Docker Postgres is fine); email provider for dev (mail catcher).

## Phase 2 — Catalog & parties
**Build:** units of measure; category tree with unlimited depth; attribute definitions with inheritance; items with attributes, UoM conversions, per-store reorder levels; vendors; customers + groups + group prices; tax rates (UI hidden unless `tax_enabled`); stores CRUD; CSV import for items/vendors/customers.
**Status: closed locally 2026-11-23** (sessions 4–5). API, web screens and 9 browser tests (Playwright) built. Lint, typecheck, 507 tests and the browser tests pass on PG18. D-87…D-91 decided. The CI run on PG16 is pending the commit and push. Report: `docs/reports/phase-2.md`.
**Accept when:** the Electronics → Mobile → Screen example works end to end (attributes inherited, Model/Screen type captured); moving an item between categories behaves per decision; import handles errors per row; all endpoints covered by the cross-tenant and role-matrix tests.

## Phase 3 — Buying & the stock engine
**Build:** `packages/stock-engine` per `04-stock-engine.md`; purchase orders; purchases with additional costs and foreign currency; partial deliveries; transfers; adjustments incl. opening balances; purchase returns; stock on hand/valuation/movement ledger screens; idempotency-key table + middleware.
**Accept when:** tests T1–T6, T9–T14 pass; property tests pass; `v_stock_balance_mismatch` is empty after randomized runs; concurrent-sale test passes on real Postgres.
**Highest technical risk in the project. Do not shortcut tests.**
**Status: built; acceptance criteria pass locally 2026-11-23** (sessions 6–9). Engine, API, web screens, cancelling posted purchases / adjustments / returns (D-106…D-108), 18 browser tests. CI green on PG16 up to 75431e8; session 9 committed (2f5e98a). Ethiopian dates shown and entered on every screen (D-109, D-110, session 10). Report: `docs/reports/phase-3.md`.

## Phase 4 — Selling & money
**Build:** sales (cash/credit, multi-line, price resolution, credit control); sales returns; payments + allocations; receivables/payables aging; customer/vendor statements; optional tax lines and withholding when enabled; printable invoice (sale) and PO; document numbering at posting.
**Accept when:** T7, T8 pass; aging buckets correct against hand-computed fixtures; credit-limit warn and block modes work; tax-off tenants show no tax UI and no tax rows; margin hidden without `reports.cost_margin` (API omits fields).
**→ Recommended milestone: closed beta with 2–3 friendly wholesalers, manual billing, before building Phase 6.**
**Status: closed 2026-11-24** (sessions 11–15, last commit e68cd81). Report: `docs/reports/phase-4.md`.

## Beta readiness (owner decided the closed beta, D-70, 2026-11-24)
Goal: 2–3 businesses the owner picks use EziTrd for their real daily work, accounts created with `tenant:create`, billed by hand. No self-signup, no online payment.
Owner answers (2026-11-25): hosting provider **Alet** (Ethiopia); domain: **`ezitrd.com`** (owned; owner confirmed 2026-11-25); at least one business ready, more to come; **one-month managed trial**, then payment (price later).

| Step | What | Who decides / does it |
|---|---|---|
| B1 | **Hosting:** one server (or VM) + PostgreSQL 16, one address `ezitrd.com` with HTTPS (D-152: no wildcard DNS or certificate), reverse proxy appending the client IP to `X-Forwarded-For` (`TRUSTED_PROXY_HOPS` set to the number of proxies in front, D-129). D-62 says an Ethiopian data centre; provider not researched (Q1). | **Owner** (provider, money). Claude researches options and writes the setup. |
| B2 | **Deploy:** one Next.js app serves screens and API (D-127): `next build` (try `output: 'standalone'` for a smaller image), `pnpm --filter @ezitrd/web start` (heap cap, D-130), secrets in `.env` on the server, `db:bootstrap` / `db:migrate` as migrator, processes restart on crash and reboot, written deploy steps (later from CI). | Claude |
| B3 | **Backups:** nightly `pg_dump` (+ WAL archiving for point-in-time restore if the host allows), copy kept off the server, **restore drill done and written down before the first beta business**. | Claude builds; owner chooses where the off-site copy lives |
| B4 | **Email:** a real sending service for invites and password resets (SPF/DKIM on `ezitrd.com`), checked against Gmail and Ethiopian addresses. | **Owner** (account, money); Claude configures |
| B5 | **Monitoring:** uptime check, API error log, disk and database size alert. | Claude |
| B6 | **Load check:** measured, not promised: a few concurrent users per tenant on the beta server; numbers written down. | Claude |
| B7 | **Fix before users:** the refresh-reuse race (two tabs refreshing at once can sign a user out); real users keep many tabs open. | Claude |
| B8 | **Paperwork:** short beta agreement (their data, no warranty, how billing works, how to leave and get data out); accountant check of the open tax points (D-114, D-123) before a beta business turns tax on; invoice print layout stays "not verified" (Q15). | **Owner** (legal, prices) |
| B9 | **Onboarding:** short user guide (first steps, CSV import of items/customers/vendors, opening stock), a way for beta users to report problems. | Claude writes; owner reviews wording |

**Status (session 22, 2026-11-26):** built locally; nothing tried on a server yet.
- B2: `docs/ops/deploy.md` (Alet app + managed DB, VPS fallback with systemd + Caddy). Blockers listed there: DB roles on managed PostgreSQL, ~~logos on disk~~ (done: logos in the database, D-135), ~~wildcard subdomain on the app platform~~ (gone: one address, D-152).
- B3: `pnpm db:backup`, `pnpm db:restore-drill` (D-132); drill passed on the dev database (`docs/ops/backup-restore.md`). Server drill still required before the first business.
- B4: SMTP login + TLS settings (D-134); Reply-To, SMTP timeouts, `pnpm mail:check` (settings, SPF/DKIM/DMARC/MX, SMTP login, test emails) and setup steps `docs/ops/email.md` (D-148). Still to do: owner opens the sending account (recommended: Brevo free) and mailboxes for support@/sales@, adds the DNS records; then Claude runs `pnpm mail:check` to Gmail, ethionet.et and Yahoo/Outlook and records the result.
- B5: `/health/db`, `pnpm ops:check --alert` (D-133).
- B6: run locally (`docs/ops/load-check.md`): 2 tenants × 5–10 users, p95 ≤ 151 ms, no wrong answers, peak 232 MB working set. Seed script `scripts/load-seed.ts`. **The server run is still to do.**
- B7: done, test first (D-131).
- B9: `docs/user-guide.md` (draft for the owner to review; support address and phone to fill in).
- **Go-live test (session 26, 2026-11-27):** local deploy rehearsal on a fresh database + production build (`scripts/go-live-rehearsal.sh`, 40 checks) and the full suites; 5 problems found and fixed (D-145: production settings check, stop on refused start, CSP + HSTS, zod jitless, `tenant:create` shows where the invite went). Report and the remaining server/owner steps: `docs/reports/go-live-test.md`.

## Phase 5 — Insight
**Build:** dashboard widgets by permission; reminders engine (cash collection, payable due, min stock, out of stock, PO overdue) generating in-app notifications and emails (dedupe via `dedupe_key`); fast-mover velocity, ABC, slow/dead stock; scheduled jobs processing tenants through `withTenant`.
**Accept when:** reminders fire once per condition, clear when resolved, never cross tenants; reports match hand-computed fixtures; dashboards load acceptably on a seeded large tenant (define target after measuring; none set yet).
**Status (session 23, 2026-11-26): built; acceptance met in tests except the large-tenant dashboard timing.** Migration 0019; `packages/api/src/insight/` (reports, reminders, digest), `routes/insight.ts`, `platform/jobs.ts` (+ `pnpm jobs:run`, in-process timer); screens `/dashboard`, `/notifications` (+ header count), `/reports`, Settings -> Reminders. D-137…D-140. Tests: `insight.int.test.ts` (20: hand-computed fast movers / ABC / slow-dead, fire once, clear, new episode, soon -> overdue, visibility per role, per-user read, digest once a day, jobs per tenant, purge), tenancy suite (+ reports/dashboard leak test, §8.9), `e2e/insight.e2e.ts` (6). **Session 24: timed on the B6 load-seed tenant, target set (D-141): dashboard p95 108 ms, reports ≤ 100 ms at 2 × 5 users; ≤ 200 ms under the 2 × 10 stress run (`docs/ops/load-check.md` run 2). No indexes needed. User guide §6 written. Phase 5 closed.** Dashboard "recent documents" not built (not in the mockup).
**R1.1 (after launch):** SMS reminders (metered, provider TBD), seasonality report (needs ≈12 months of data — ESTIMATED), e-invoice integration, Ethiopian-calendar polish if not complete.

## Phase 6 — SaaS layer & launch
**Build:** self-signup with email verification and bot protection; trial and lifecycle jobs (trial → active → grace → read-only → closed); plans and limits; online payment integration + manual activation fallback; platform admin console; tenant data export; backups + restore drill; monitoring/alerting; rate limiting; security hardening; external penetration test; legal pages (terms, privacy) reviewed locally; production deployment on the chosen Ethiopian data centre.
**Accept when:** a stranger can sign up, verify, use the trial, pay (or be manually activated), and be correctly restricted after expiry; restore drill documented; pen-test findings resolved or consciously accepted in writing.
**Status (session 24):** tenant data export built (D-142: Settings -> Your data, ZIP of CSV, tested incl. cross-tenant and in the browser). Backups + restore drill, monitoring and rate limiting came with the beta work (B3, B5). **Waiting on the owner:** plans, limits and trial rules (Q4, Q19), grace length and what happens to a closed tenant's data (Q5), the payment provider, legal pages, the pen-test. Self-signup waits too (D-70: closed beta first).

**Status (session 27, 2026-11-30):** owner changed D-70: self-signup now. Built (D-147): landing site on ezitrd.com (English/Amharic, self-hosted fonts), signup with email confirmation, 30-day trial or pay first, manual activation `pnpm billing:activate`, trial end -> read-only job, find my workspace (removed again by D-152: the sign-in finds the business). Still to build: Chapa payment, "first 100" price lock, trial-ending email, subscription expiry, plan limits (Q4/Q19), legal pages, CAPTCHA if abused.

## Amharic UI (D-149)
Owner asked 2026-12-01. Plan and steps 0–6: `docs/plans/amharic.md` (ESTIMATED 5–7 sessions + native reviewer). Recommended order: steps 1–3 (plumbing, move screen text into the dictionary, server text) soon, since they change nothing visible; Amharic text and switch-on after the review (Q22).

## Later
POS/touch sales, barcode scanning, customer portal, dated price lists, multi-currency sales, bank/cash accounts and light accounting, expiry/serial tracking, mobile app.

## Definition of done (every task)
Typed; validated (zod); permission-checked; audited where it changes data; covered by tenancy + role tests; migrations forward-only; docs updated (`02-decisions.md`, `CLAUDE.md` commands); no money/qty floats; no hardcoded tax rate.
