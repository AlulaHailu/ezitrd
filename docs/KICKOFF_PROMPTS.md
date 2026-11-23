# Kickoff prompts for Claude Code

Paste one prompt at a time, in order. After each phase: run the tests, read the summary Claude gives you, commit, and only then move on. If Claude proposes to deviate from `docs/02-decisions.md`, make it ask you first.

Tip: start each session with "Read CLAUDE.md and the docs it lists, then summarize in 10 lines what you will and will not do." If the summary is wrong, fix it before any code is written.

---

## Phase 1 — Foundation

```
Read CLAUDE.md and every file it lists under "Read first". Then do Phase 1 from docs/07-roadmap.md.

Step 1 — plan only. Reply with: (a) the monorepo layout you will create (confirm or adjust the proposal in CLAUDE.md), (b) the exact tooling (pnpm, TypeScript strict, Fastify, Next.js, Vitest, Testcontainers, a SQL migration runner), (c) anything in the docs you think is wrong, ambiguous or risky. Do not write code yet. Wait for my answer.
```

After you approve the plan:

```
Proceed with Phase 1 as planned. Rules:
1. Start by applying db/migrations/0000–0008 to a real PostgreSQL 16 (Docker) and make `db/tests/rls_smoke.sql` pass. Turn its checks into automated Vitest + Testcontainers tests (pnpm test:tenancy). Fix migrations only by adding NEW migration files once the first run is committed; before that, you may correct the draft.
2. Implement withTenant exactly as in docs/05-security-multitenancy.md, three pools (app, platform; migrator only in deploy scripts), tenant resolution by subdomain via resolve_tenant(), auth (Argon2id, access + rotating refresh, lockout, password reset), permission middleware using the keys in packages/shared, user management for Admin, audit logging, tenant-status middleware (read-only/closed), tenant branding on the login page, and a minimal Next.js shell.
3. Write the cross-tenant test suite listed in docs/05 §8 as far as the existing endpoints allow, including the pooled-connection interleaving test and the privilege tests for ezitrd_app.
4. Add `pnpm db:lint` that runs `SELECT assert_rls_coverage();` and make CI fail on it.
5. Update CLAUDE.md "Commands" with the real commands and docs/02-decisions.md with anything decided.
Finish with a short report: what works, what does not, what you were unsure about. Do not claim anything is tested unless you ran the test.
```

---

## Phase 2 — Catalog & parties

```
Do Phase 2 from docs/07-roadmap.md: units of measure, unlimited-depth categories, attribute definitions with inheritance (use the recursive CTE in docs/03-data-model.md), items with attribute values, UoM conversions, per-store reorder levels, vendors, customers + groups + group prices, tax rates (UI hidden unless tenant.tax_enabled), stores CRUD, CSV import for items/vendors/customers.
Match the Items mockup in docs/mockups-source/Items.dc.html, including the "Defined in" column for inherited attributes. Cost is never an item field.
Every endpoint needs permission checks and must be covered by the generated cross-tenant and role-matrix tests. Ask me before deciding what happens to attribute values when an item changes category (Q9 in docs/08-open-questions.md).
```

---

## Phase 3 — Buying & stock engine (highest risk)

```
Do Phase 3. Build packages/stock-engine first, test-first, exactly per docs/04-stock-engine.md. Implement tests T1–T6 and T9–T14 BEFORE the code that makes them pass. Use decimal.js; never floats. Use largest-remainder allocation as specified.
Then: purchase orders (statuses per Order mockup, including "Close remaining short"), purchases with additional costs and foreign currency, partial deliveries, transfers (dispatch/receive with child batches), adjustments incl. opening balances, purchase returns, the stock on hand / valuation / movement ledger screens, and the idempotency-key table + middleware for POST endpoints.
Add property-based tests: random sequences of operations must keep the invariants in docs/03-data-model.md and leave v_stock_balance_mismatch empty. Include the concurrent-sale test against real Postgres.
Before writing code, tell me which of Q6, Q8 you need answered. Do not guess.
```

---

## Phase 4 — Selling & money

```
Do Phase 4: sales (cash/credit, multi-line, price resolution: customer-group price then item default), credit control (warn vs block per tenant setting, override permission), sales returns, payments with allocations, receivables/payables aging, customer and vendor statements, optional tax lines and withholding when tenant.tax_enabled, printable sale invoice and PO, numbering assigned at posting.
Acceptance: tests T7 and T8 pass; aging matches the Aging mockup's numbers when seeded with the sample data in docs/06-screens.md; with tax disabled no tax field or row exists anywhere; the API omits cost/COGS/margin for users without reports.cost_margin.
Do not hardcode any tax rate. If a tax rule is unclear, add it to docs/08-open-questions.md and ask me.
```

After Phase 4, **stop and run a closed beta** with 2–3 real wholesalers before Phase 6.

---

## Phase 5 — Insight

```
Do Phase 5: dashboard widgets by permission (match Dashboard mockup), reminders engine (cash collection, payable due, min stock, out of stock, PO overdue) generating in-app notifications and a daily email digest, with dedupe via notification.dedupe_key; fast-mover velocity, ABC classification, slow/dead stock. Scheduled jobs must list tenants with the platform pool and then process each tenant through withTenant on the app pool. Add tests that reminders never cross tenants and that they clear when the condition resolves.
```

---

## Phase 6 — SaaS layer & launch

```
Do Phase 6 in this order, asking me before each external dependency: (1) pending_signup flow with email confirmation and bot protection; (2) trial + lifecycle jobs (trial → active → grace → read-only → closed); (3) plans and limits enforced in the API (I must give you the numbers, Q4/Q19); (4) subscription payment with manual activation fallback (I must choose the gateway, Q2 — do not invent one); (5) platform admin console (tenants, plans, subscriptions, audited support access); (6) tenant data export; (7) backups, restore drill script and monitoring; (8) hardening checklist and a written list of what must be pen-tested.
```

---

## Useful standing prompts

**Review before commit**
```
Review the diff for: any query on the request path that runs outside withTenant; any place a tenant id comes from the client; any float used for money or quantity; any write to stock tables outside packages/stock-engine; missing permission checks; missing audit log entries; missing tests. List problems; fix them.
```

**Doc sync**
```
Compare what the code now does with docs/02-decisions.md, docs/03-data-model.md and CLAUDE.md. List every mismatch and update the docs (or tell me if the code is wrong).
```

**Blunt status**
```
Give me a blunt status: what is done, what is half-done, what is untested, what you are least sure about, and the three biggest risks right now.
```
