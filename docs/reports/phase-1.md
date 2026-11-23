# Phase 1 report — Foundation (tenancy, auth, RLS, audit)

Date: 2026-11-23. Covers session 1 and session 2.
Status: **acceptance criteria met in automated tests; human browser check still pending.** Phase 1 is not closed until the owner has used the UI in a real browser (see "Not done").

## Acceptance criteria (docs/07-roadmap.md)

| Criterion | Result | Evidence |
|---|---|---|
| Every applicable test in docs/05 §8 passes in CI | ✅ | §8.1, 8.2, 8.6, 8.7, 8.10 in `packages/db/test/rls.tenancy.test.ts`; §8.3, 8.4, 8.5, 8.6, 8.8, 8.11 in `apps/api/test/api.tenancy.test.ts`. CI green on PG16 (run 45141437859). |
| §8.9 background jobs | n/a yet | No background jobs exist. Add the test when reminders are built (Phase 5). |
| `rls_smoke.sql` logic reproduced as automated tests | ✅ | Every smoke check (fail-closed, isolation, composite FK, immutable ledger, negative stock, gapless numbering, resolve_tenant, privileges) has a matching Vitest test. |
| `assert_rls_coverage()` runs in CI | ✅ | Run by `db:migrate` after every migration, plus `pnpm db:lint`, plus a test that it fails on a table without RLS. |
| A created tenant logs in on its own subdomain and cannot see another tenant's data | ✅ (tests + curl) | `api.tenancy.test.ts`; checked through the Next.js proxy with curl in both sessions. |
| Same email in two tenants works | ✅ | `auth.int.test.ts`: "the same email signs in separately on each tenant host". |
| Admin adds a Sales user who is blocked from `/settings` | ✅ | `users.int.test.ts`: "(roadmap acceptance)". |

Local run 2026-11-23: `pnpm lint` ✅, `pnpm typecheck` ✅, `pnpm test` 193/193 ✅ (PG18).

## What works (built and tested)
- Monorepo, TypeScript strict, ESLint + `lint:tenancy` guards, Vitest on real PostgreSQL, GitHub Actions on PG16.
- Migration runner (`db:bootstrap`, `db:migrate`, `db:lint`), checksums, forward-only enforcement; migration 0009.
- `withTenant` (Kysely transaction), separate app and platform pools, `TenantTx` type so tenant code cannot get a plain connection.
- Tenant from Host header only; `X-Forwarded-Host` trusted only from `TRUSTED_PROXIES`; unknown tenant → 404.
- Auth: Argon2id, login with lockout, 15-min access token, rotating 14-day refresh with family revocation, forgot/reset password, invites, change password, `token_version` revocation.
- Permissions checked on the server for every route; the role matrix is tested for every route × every preset role.
- Users admin (invite, role change, deactivate) with "at least one active Admin" enforced under row locks.
- Audit log on every write; read-only tenant status blocks writes.
- Branding: company name, colour, logo upload (type/size check, re-encoded, tenant-checked serving).
- `pnpm tenant:create` CLI.
- Next.js shell: login, forgot/reset, accept invite, dashboard (empty), users, settings.

## Not done / known gaps (honest)
1. **No human has used the UI in a browser yet.** Session 2 confirmed only that `pnpm dev` starts, both tenants serve their pages and branding through the proxy, and an unknown subdomain shows "Workspace not found". Layout, flows and error messages are unchecked by a person.
2. **Testcontainers not used.** No Docker on the dev PC, so tests use the local PostgreSQL 18 with throwaway databases (D-61). CI uses PG16. Revisit when Docker is available.
3. **No PgBouncer test, no load test, no backup/restore test.** `withTenant` is designed for transaction-mode pooling but has never run behind a pooler.
4. **Rate limits are in-process memory.** Fine for one API instance; wrong for two or more (needs a shared store).
5. **Email is console-only** (`MAIL_TRANSPORT=console`). No mail catcher and no real provider. Owner decision pending (Mailpit or console).
6. **Argon2id parameters not measured** on production hardware (ESTIMATED).
7. **No TOTP for Admins** (recommended before public launch, not a Phase 1 item).
8. **Self-signup not built.** Tenants are created with the CLI. Signup is planned for later (D-17, Phase 6).
9. Unknown subdomain: the API returns 404, but the web page shell returns HTTP 200 and then shows "Workspace not found". Cosmetic, no data exposed. Could become a real 404 page later.
10. `next dev` writes `apps/web/AGENTS.md` (Next.js 16 notes for AI agents). Either commit it or set `agentRules: false`. Owner to choose.

## Unsure
- How the Next.js `/api/*` rewrite behaves in a production deployment (headers, timeouts, body size limits for logo upload). Only tested with `next dev`.
- Whether the PROPOSED auth parameters (D-83) suit real users in Ethiopia (e.g. 14-day refresh on shared office PCs).

## Re-plan for Phase 2 (Catalog & parties)
Pace: Phase 1 took two sessions (one long build session plus a short closing session). That is the only data point; any Phase 2 estimate is **ESTIMATED**.

Proposed order (each step ends with tests, including cross-tenant and role-matrix coverage, which the route table generates automatically for new routes):
1. Stores CRUD and units of measure (small, exercises the patterns).
2. Category tree (unlimited depth, cycle trigger already in 0002) and attribute definitions with inheritance.
3. Items: attributes, UoM conversions, per-store reorder levels. Worked example: Electronics → Mobile → Screen.
4. Vendors, customers, customer groups, group prices.
5. Tax rates (hidden unless `tax_enabled`).
6. CSV import for items/vendors/customers with per-row errors.

Owner decisions needed before or during Phase 2:
- **Q9:** when an item moves to another category, keep its old attribute values hidden, or delete them? (Needed by step 3.)
- **Q13:** Ethiopian calendar library choice (Pagume edge cases). Needed if Phase 2 screens show Ethiopian dates; otherwise it can wait for Phase 3 documents.
