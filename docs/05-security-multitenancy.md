# 05 — Security and multi-tenancy

This is the part that can sink the business: a single cross-tenant leak ends trust. Treat everything here as mandatory unless marked PROPOSED/OPEN.

## 1. Isolation model (D-10, D-11)
One shared database, one schema. Every tenant row carries `tenant_id`. Four independent walls:

| Wall | Mechanism | Failure it stops |
|---|---|---|
| 1. Database RLS | `ENABLE` + `FORCE ROW LEVEL SECURITY`, policy `tenant_id = current_tenant_id()` with `WITH CHECK` | Forgotten `WHERE tenant_id` in app code, SQL injection that cannot change role |
| 2. Database role | API connects as `ezitrd_app` (NOBYPASSRLS, not owner, column-limited grants) | App accidentally using a privileged connection |
| 3. Composite FKs | `(tenant_id, x_id) → parent(tenant_id, id)` | Cross-tenant references (FK checks bypass RLS, so this is needed) |
| 4. Application | Tenant id from verified session only; explicit tenant filter in queries; permission checks; 404 for foreign ids | Logic bugs, IDOR |

**Fail-closed:** if `app.tenant_id` is unset, `current_tenant_id()` is NULL and every policy evaluates to NULL → zero rows, writes rejected. Proven in `db/tests/rls_smoke.sql`.

### Three database roles
| Role | Used by | Attributes | Notes |
|---|---|---|---|
| `ezitrd_migrator` | deployment tooling, backups | owns schema, NOBYPASSRLS | member of `ezitrd_platform` (needed to own `resolve_tenant`), so it also sees every tenant through `platform_access`; backups run as this role (`pg_dump --enable-row-security`); protect the credential |
| `ezitrd_app` | API request path | NOBYPASSRLS, no CREATE | no access to platform tables; read-only on `plan`, `subscription*`; column-limited UPDATE on `tenant`; cannot UPDATE/DELETE history |
| `ezitrd_platform` | signup, platform console, trial/expiry/billing jobs, reminder generation | NOBYPASSRLS; all tenants through the `platform_access` policy (D-150) | tiny pool, separate code module, every call audited; cannot UPDATE/DELETE `batch`, `stock_movement`, `audit_log` |

**No role has BYPASSRLS (D-150, 2026-12-01).** Managed PostgreSQL (AletCloud) gives an admin login with CREATEROLE but without BYPASSRLS, and PostgreSQL 16 lets only a BYPASSRLS role create one. Instead every tenant table (and `tenant`) has two policies, OR-ed by PostgreSQL:

| Policy | For | Rule |
|---|---|---|
| `tenant_isolation` | everyone | `tenant_id = current_tenant_id()` (USING + WITH CHECK). The only policy the app role gets. |
| `platform_access` | `ezitrd_platform` and its members only | `USING (true) WITH CHECK (true)`: all rows, the same reach BYPASSRLS gave. |

`apply_tenant_rls(table)` creates both. `assert_rls_coverage()` (after every migration and in CI) refuses: a tenant table missing either policy, any other policy, a `platform_access` widened to other roles or narrowed, and `ezitrd_app` being a member of `ezitrd_platform` or `ezitrd_migrator` (it would inherit the all-tenant policy) or having SUPERUSER/BYPASSRLS. Tests: `packages/db/test/rls.tenancy.test.ts`, block "D-150".

Reminder/analytics background jobs that iterate tenants should **not** use `ezitrd_platform` for tenant data: list tenant ids with the platform pool, then process each tenant with `withTenant(app pool, tenantId, …)`.

### The `withTenant` helper (single entry point for tenant data)
Implemented in `packages/db/src/with-tenant.ts`. Since Phase 1 it uses a **Kysely transaction** (D-61, approved 2026-11-23): `fn` receives a typed `trx` instead of a raw `pg` `PoolClient`. The semantics are unchanged: BEGIN → transaction-local `set_config` → your code → COMMIT, or ROLLBACK on any error.
```ts
import { sql } from 'kysely';

export async function withTenant<T>(db: AppDb, tenantId: string, fn: (trx: TenantTx) => Promise<T>): Promise<T> {
  if (!isUuid(tenantId)) throw new Error('invalid tenant id');
  return db.transaction().execute(async (trx) => {
    // third arg true = transaction-local: the setting disappears at COMMIT/ROLLBACK, so a pooled
    // connection can never carry one tenant's context into another request.
    await sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`.execute(trx);
    return fn(trx as TenantTx);
  });
}
```
`AppDb` is the Kysely instance on the `ezitrd_app` pool; `TenantTx` is a branded transaction type so code that needs tenant context cannot be handed a plain connection by mistake. Raw SQL still works inside: `` sql`...`.execute(trx) ``. The platform equivalent is `withPlatform(platformDb, fn)`, used only under `packages/api/src/platform`.

Rules: no tenant query outside `withTenant`; works with PgBouncer in *transaction* mode (because of `set_config(..., true)`), **not** with session-level `SET`. Test it behind PgBouncer before launch (not done yet). `pnpm lint:tenancy` (`scripts/lint-tenancy.mjs`) enforces in CI: the platform connection is used only under `packages/api/src/platform`; the app pool is created only in the API wiring file (`packages/api/src/db.ts`); in `apps/web` only `src/server/api.ts` may import `@ezitrd/api`, `@ezitrd/db` or `@ezitrd/stock-engine` (D-127; that file imports `server-only`, so it can never reach browser code); no `NEXT_PUBLIC_*` variable whose name looks like a secret; no raw `pg` Pool/Client outside `packages/db`; no writes to stock tables outside `packages/stock-engine`; no tenant id read from the request.

## 2. Tenant resolution and login
1. Browser opens `abc.ezitrd.com`. Edge/API extracts the subdomain from the **Host** header (lowercase; reject anything not matching `^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$` or in `reserved_subdomain`).
   *Host and client IP (D-129, since the API runs inside Next.js, D-127):* the tenant comes from the `Host` header only. `X-Forwarded-Host` is ignored unless `TRUST_FORWARDED_HOST=true`, which is only for a front proxy known to rewrite Host (then its last entry is used). The client IP (rate limits, audit log, session rows) is read from `X-Forwarded-For`, counting `TRUSTED_PROXY_HOPS` entries from the right: each proxy appends the address it saw, so the entry added by our nearest trusted proxy cannot be chosen by the client. 0 hops (default; nothing in front, e.g. local dev) = header ignored, IP unknown (NULL). Next.js itself sets `X-Forwarded-For` to the TCP peer only when the header is absent, so with 0 hops a client-written value is never used. Every API answer is `cache-control: no-store` unless the route sets its own. Code: `packages/api/src/http/client.ts`. **Open with AletCloud before go-live:** does its proxy keep `Host`, and does it append the client IP to `X-Forwarded-For`? Until confirmed, per-IP limits behind Alet are not trusted; the per-account lockout (D-83) still applies.
2. API calls `resolve_tenant(subdomain)` (SECURITY DEFINER; returns id, company name, logo, brand colour, status only). Unknown or `closed` → generic 404 page (same response/timing as unknown).
3. Login page renders the tenant's name/logo/colour. User posts email + password to `/auth/login`; the API looks the user up **inside** `withTenant(tenantId)`. Same email can exist in different tenants.
4. Success → access token (≈15 min, JWT with `sub`, `tid`, `rid`, `ver`, `sid` = session id = refresh `family_id`) + rotating refresh token (stored hashed in `user_session`, httpOnly, Secure, SameSite=Lax cookie, scoped to the tenant host). Reuse of an old refresh token revokes the whole `family_id`.
5. Every request: verify token → check `tid` equals the tenant resolved from the **host header** (mismatch = 404) → open `withTenant(tid)` → load user and role permissions (`ver` must match) → session `sid` must have a live row in this tenant and not be idle (D-83, below) → permission check.
6. Never accept a tenant id from body, query, path, or custom header. Never use a shared auth cookie across subdomains (cookie is host-only, no `Domain=` attribute).

Lockout and abuse: Argon2id (tune to ≈100–250 ms on prod hardware; parameters ESTIMATED until measured); generic error messages; optional TOTP for Admin (recommended before public launch).

Auth parameters (**DECIDED** 2026-11-23, D-83; constants in `packages/api/src/config.ts` and `packages/api/src/routes/auth.ts`):

| Setting | Value |
|---|---|
| Access token | 15 min (JWT, HS256) |
| Idle timeout | **15 min** without user activity → session ends on the server, browser shows the sign-in page (warning 1 min before). No daily/absolute limit. Built 2026-11-23, details below |
| Refresh token | rotated on every use; reuse of an old one revokes the whole family; browser-session cookie (no Max-Age), so closing the browser ends the session. Each row also has a server-side `expires_at` of 24 h as a technical backstop only (PROPOSED; an active session rotates its row every ≤15 min, so this never ends a session in use) |
| Password reset token | 30 min, single use, stored hashed (`auth_token`) |
| Invite token | 72 h, single use, stored hashed (`auth_token`) |
| Account lockout | after 5 failed logins: locked 1 min, then 2, 4, 8 … capped at 60 min per further failure; reset on success |
| Password length | 10–128 characters |
| Rate limits (per IP, in-process memory) | login 10/min; refresh 300/min (D-122: every full page load refreshes and an office shares one IP; a 429 on refresh makes the browser wait and retry once, it never signs the user out); forgot-password 5 per 15 min; reset-password 10 per 15 min. The heartbeat has no per-IP limit on purpose (an office of many users shares one IP); it needs a valid live session |

How the idle timeout works (D-83; code in `packages/api/src/auth/session.ts`, `apps/web/src/components/IdleGuard.tsx`):
- A session is one refresh family. Its live `user_session` row holds `last_activity_at` (migration 0010). Refresh rotation copies it to the new row, so **refreshing is not activity**: a tab left open cannot keep itself signed in.
- **Activity** = any signed-in API request (written at most once a minute per session) or `POST /api/auth/activity`, the heartbeat the web app sends at most once a minute and **only after real input** (click/tap, key, scroll/wheel, touch; mouse movement alone does not count). The heartbeat always writes.
- Every signed-in request checks the live row with the **database clock**. Over 15 min → the session is revoked (committed), audited as `auth.idle_timeout`, and the request gets 401 `SESSION_IDLE`. Refresh on an idle session is refused the same way. No live row (logged out, revoked, expired, other tenant) → 401. Logout therefore ends access tokens at once, not after up to 15 min.
- Signed-in responses carry `x-session-idle-remaining` (seconds); login/refresh return `idleRemainingSec`. The browser times its 1-minute warning ("You will be signed out in 60 seconds. [Stay signed in]") and its sign-out from these, shares the deadline across tabs (`BroadcastChannel`), and on timeout or any `SESSION_IDLE` logs out and goes to `/login?reason=idle&next=<page>`. After sign-in it returns to `next` (same-origin paths only).

The rate-limit store is in-process memory (`packages/api/src/http/rate-limit.ts`). That is fine for one server process (screens and API run in the same Next.js process, D-127); with more than one process or instance it needs a shared store (e.g. Redis), and a restart resets the counters. Per-account protection is the lockout above, not a rate limit.

## 3. Roles and permissions (D-13)
Permission keys (shared constant in `packages/shared`; the SQL in `0008` must match):

`items.view` `items.manage` `categories.manage` `vendors.view` `vendors.manage` `customers.view` `customers.manage` `orders.view` `orders.manage` `purchases.view` `purchases.create` `purchases.cancel` `stores.view` `stores.manage` `transfers.view` `transfers.create` `transfers.receive` `stock.view` `stock.adjust` `sales.view` `sales.create` `sales.cancel` `sales.override_price` `sales.override_credit_limit` `returns.create` `payments.view` `payments.record` `reports.view` `reports.cost_margin` `dashboard.view` `reminders.manage` `users.manage` `roles.manage` `settings.manage` `audit.view` `billing.manage`

| Preset role | Permissions |
|---|---|
| **Admin** | all keys (so a solo business needs one user). Cannot be stripped of `users.manage`/`roles.manage`; tenant must keep ≥ 1 active Admin |
| **Manager** | all except `users.manage`, `roles.manage`, `settings.manage`, `billing.manage` |
| **Storekeeper** | item/vendor/order/purchase view+create, stores, transfers (create+receive), stock view+adjust, returns, dashboard |
| **Sales** | items view, customers view+manage, sales view+create, returns, payments view+record, stock view, dashboard |
| **Viewer** | every `*.view` + `reports.view` + `dashboard.view`; **not** `reports.cost_margin` |

- `reports.cost_margin` controls visibility of cost, COGS and margin everywhere (API must omit those fields, not just hide them in the UI).
- Store restriction: if `app_user.all_stores = false`, queries and postings are limited to `user_store_access` stores (enforce in the API query layer; RLS handles tenant, not store).
- Dashboard widgets are role-based by permission, not by role name.

## 4. Tenant lifecycle enforcement (D-18)
| Status | Behaviour |
|---|---|
| `trial` | full access up to plan limits; `trial_ends_at` enforced by a daily platform job |
| `active` | full access |
| `grace` | full access + persistent banner (length of grace is OPEN, ESTIMATED 7 days) |
| `read_only` | middleware rejects every non-GET request except login, export and billing payment |
| `closed` | subdomain resolves to a generic page; data retained per retention policy (OPEN) then deleted by a reviewed procedure |

Trial limits (users, stores, items, documents per day) are enforced in the API, never only in the UI.

## 5. Signup hardening (D-17, built as D-147)
Signup runs only on the apex host (`ezitrd.com`, `www`), in `packages/api/src/platform/apex.ts` + `signup.ts` on the **platform** connection (no tenant exists yet). Flow: form -> zod (`packages/shared/src/signup.ts`: address 3-30, starts with a letter, no `--`) -> honeypot -> per-IP limit (10/h) and per-email limit (5/h, counted in `signup_attempt`) -> advisory lock on the address -> not reserved (`reserved_subdomain`, the only copy of the list), not a tenant, not held by another open `pending_signup` (reserved and taken both answer "taken") -> `pending_signup` (token stored as SHA-256, 24 h; **no password**) -> email link to `<apex>/signup/confirm` -> the person **presses a button** (POST; a GET never confirms, mail scanners open links) -> one platform transaction: trial = tenant (`trial`, `trial_ends_at` +30 d) + `provision_tenant_defaults` + first Admin with an invite + audit + row consumed; paid = email confirmed, address held 14 days, workspace created only by `pnpm billing:activate` after the payment is confirmed. The Admin chooses the password on the tenant's own accept-invite page. "Find my workspace" answers the same 200 whether or not the email exists. Session cookies stay host-only on the tenant address; the apex never sets one. CAPTCHA provider still not chosen (honeypot + limits for now); disposable-email blocklist not built.

## 6. Files and branding
Logo upload: allow PNG/JPEG/SVG-sanitised (or reject SVG initially), ≤ 1 MB, re-encode raster images, strip metadata, store at `tenants/<tenant_id>/logo-<hash>.<ext>`. Serve through a route that checks tenant context (or signed URLs with short expiry). Never trust file names or MIME from the client.
**As built:** SVG rejected; PNG/JPEG re-encoded to PNG ≤ 512 px; key `tenants/<tenant_id>/logo-<hash>.png` built by the server. The file is a row of `tenant_file` in the database (D-135, `tenant_id` + RLS), read and written inside the request's tenant transaction; `/api/public/logo` serves only the logo named by the Host tenant's own row. Tests: §8 item 8 in `packages/api/test/api.tenancy.test.ts` (B cannot read or write A's file row; a replaced/removed logo's row is deleted).

## 7. Data protection and operations
- TLS everywhere; HSTS; wildcard certificate automation (provider-dependent, OPEN).
- Encrypt secrets (TOTP secrets, gateway keys) at application level; env/secret store, never in git.
- Backups: 3-2-1, off-site copy, point-in-time recovery, **monthly restore drill** with a written result. A backup never restored is not a backup.
- Per-tenant export (CSV/XLSX) as a feature and as the offboarding path. **As built (D-142):** `GET /api/export` (`settings.manage`, a GET so it works while read-only, 3 per minute per IP, audited `tenant.export`) returns one ZIP of CSV files built inside the request's `withTenant` transaction, every query also `WHERE tenant_id = <session tenant>`; password hash, TOTP secret, token version, sign-in tokens, sessions and cached replies are never selected; text that a spreadsheet would run as a formula gets a leading `'`. Tests: `export.int.test.ts` (10, incl. "every tenant table is exported or listed as not exported") and "the data export holds only tenant A rows" in `api.tenancy.test.ts`.
- Logs must never contain passwords, tokens, or full request bodies; include `tenant_id` and `request_id` in every log line.
- Dependency scanning and lockfile audit in CI. External penetration test before public launch (budget it).
- Ethiopian data-protection legal requirements for hosting and personal data were **not researched** — OPEN, get local legal advice before launch.

## 8. Mandatory automated tests (Phase 1, then forever)
`pnpm test:tenancy` against a real Postgres (Testcontainers), two tenants seeded with overlapping data (same SKUs, same emails):
1. No tenant context ⇒ every table returns zero rows (loop over all tables via `information_schema`).
2. Tenant A cannot SELECT/UPDATE/DELETE/INSERT tenant B rows on every table with `tenant_id` (generated test per table).
3. Every list/detail/update/delete API endpoint with tenant B's ids while authenticated as tenant A → 404 and no side effects (generated from the route table).
4. Search, export, report, autocomplete and dashboard endpoints never include B's data.
5. Token for tenant A presented on tenant B's host → 404.
6. Pooled-connection test: run requests for A and B interleaved on a pool of size 1; assert no context bleed.
7. `assert_rls_coverage()` passes after all migrations; CI fails if a new table lacks policy or grants.
8. Files: A cannot fetch B's logo/attachments by path guessing.
9. Background jobs: reminder generation for A creates notifications only under A. **As built (Phase 5):** `packages/api/src/platform/jobs.ts` lists tenant ids on the platform pool and processes each tenant in `withTenant`; tests: "§8.9 reminder generation for A writes only under A" in `api.tenancy.test.ts` and "scheduled job: every tenant, each on its own" in `insight.int.test.ts` (every notification's entity belongs to its own tenant). Notification visibility is checked on the server per kind (D-137).
10. `ezitrd_app` cannot read `platform_admin`, cannot insert into `tenant`, cannot UPDATE/DELETE history tables (privilege tests).
11. Role/permission tests: each endpoint × each preset role matrix (allowed/forbidden), generated from the route metadata.

## 9. Threats to keep in mind (not exhaustive)
IDOR; mass assignment (client sets `tenant_id` or `status`); SQL injection (parameterise everything); JWT misconfiguration (pin algorithm, short expiry, key rotation); subdomain takeover / wildcard DNS misconfig; host-header injection; CSV/formula injection in exports; open redirects after login; SSRF in any future URL fetcher; timing leaks in login and tenant resolution; privilege escalation by editing own role; stale permission cache after role change; noisy-neighbour (one tenant's heavy report starving others — add statement timeouts and per-tenant rate limits).
