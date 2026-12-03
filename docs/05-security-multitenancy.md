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
**One address for every business (D-152, since 2026-12-02).** Everything is on `https://ezitrd.com` (landing at `/`, the app at `/login`, `/dashboard`, …). The `Host` and `X-Forwarded-Host` headers choose nothing. The tenant comes only from something the client cannot forge (code: `packages/api/src/http/route.ts`, `http/tenant.ts`, `routes/auth.ts`; lookups in migration 0023):

| Request | Tenant from |
|---|---|
| signed-in API calls | `tid` in the verified access token (HS256, `JWT_SECRET`) → `resolve_tenant_by_id()`; unknown or `closed` → 401 |
| sign-in | `login_tenants(email)`: tenants (not closed) with an active user of that email; the password is checked in each |
| refresh, sign-out | `session_tenant(sha256(refresh cookie))` |
| reset password, accept invite | `auth_token_tenant(sha256(token), purpose)` |
| forgot password | every tenant where an active, verified user has that email (one email per business; same answer whether or not any exists) |

The four lookups are `SECURITY DEFINER` (owner `ezitrd_platform`, EXECUTE for the app role), return tenant ids only (plus branding for `resolve_tenant_by_id`) and never return closed tenants. Everything after the lookup runs inside `withTenant` with RLS as before.

1. **Sign-in** (`POST /api/auth/login`, email + password [+ `workspaceId`]): the password is checked in every candidate tenant (at most 20). One match → signed in. Several → `{ chooseWorkspace: [{id, name}] }` with only the businesses where the password matched; the browser sends the choice back with the password, which is checked again (`workspaceId` only narrows the candidates, it never skips the password). Nothing about a business is shown before the password is right. A failed attempt is counted (lockout, D-83) only when the password is wrong in every candidate business (then in each of them): a password that is right in one business never counts as a failure in another. Every failure answers the same generic 401 as an unknown email (which still runs one Argon2 check, for equal timing).
2. Success → access token (≈15 min, JWT with `sub`, `tid`, `rid`, `ver`, `sid` = session id = refresh `family_id`) + rotating refresh token (stored hashed in `user_session`; httpOnly, Secure, SameSite=Lax, host-only cookie on `/api/auth`). Reuse of an old refresh token revokes the whole `family_id` (30 s grace for two tabs, D-131). One browser = one refresh cookie = **one business at a time**; signing in to another replaces it, and an open tab of the first business reloads to the dashboard on its next refresh.
3. Every signed-in request: verify token → `resolve_tenant_by_id(tid)` → open `withTenant(tid)` → load user and role permissions (`ver` must match) → session `sid` must have a live row in this tenant and not be idle (D-83, below) → permission check. A token of tenant A with an id of tenant B in the path → 404 (RLS finds nothing).
4. Branding: sign-in pages show EziTrd's own name and logo (no business is known yet). After sign-in the screens show the business's name, colour and logo from `/api/me`; the logo is served only to a signed-in user of that tenant (`GET /api/branding/logo`, fetched with the token). There is no public logo URL.
5. Never accept a tenant id from body, query, path, header or the address. `workspaceId` at sign-in is only a choice among tenants whose password already matched.
6. `tenant.subdomain` stays as an internal unique **workspace code** (CLI commands, export file name, billing reference); signup makes it from the business name + 4 random characters. It is never used to find a tenant for a request.

*Client IP (D-129):* the client IP (rate limits, audit log, session rows) is read from `X-Forwarded-For`, counting `TRUSTED_PROXY_HOPS` entries from the right: each proxy appends the address it saw, so the entry added by our nearest trusted proxy cannot be chosen by the client. 0 hops (default; nothing in front, e.g. local dev) = header ignored, IP unknown (NULL). Next.js itself sets `X-Forwarded-For` to the TCP peer only when the header is absent, so with 0 hops a client-written value is never used. Every API answer is `cache-control: no-store` unless the route sets its own. Code: `packages/api/src/http/client.ts`. **Open with AletCloud before go-live:** does its proxy append the client IP to `X-Forwarded-For`? Until confirmed, per-IP limits behind Alet are not trusted; the per-account lockout (D-83) still applies.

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

### 2a. Platform admin console (D-153, built from 2026-12-02)

Staff sign in at `/admin`; the API is `/api/admin/*` (`packages/api/src/platform/admin`). Isolation from the businesses:
own accounts (`platform_admin`), own token secret (`PLATFORM_JWT_SECRET`, never equal to `JWT_SECRET`) and audience
(`ezitrd-platform`), own refresh cookie (`ezitrd_admin_rt`, `SameSite=Strict`, path `/api/admin/auth`), own audit log
(`platform_audit`, append-only), platform database connection only. No console table is readable by `ezitrd_app`
(tested). A business token is refused by every console route and a console token by every business route (tested both
ways, with cookies too). Sign-in = password **and** authenticator code (RFC 6238; each code works once; 10 one-time recovery
codes); no authenticator set up = no sign-in; 5 failures lock the account 15 min and email `OPS_ALERT_EMAIL`; 15-min idle
and 8 h maximum, both checked on the server; an old refresh token used again ends the session. Authenticator secrets are
stored AES-256-GCM encrypted with a key from `PLATFORM_TOTP_KEY`. The console is off (404) unless both secrets are set.
Staff accounts exist only through `pnpm admin:create` (no web route creates or promotes one).

**Support access with the business's consent (D-153 step 7, migration 0027).** The business's Admin (`settings.manage`)
opens a 24 h grant (`support_grant`, tenant table + RLS; one open per business) and can end it at any time. Only while it
is open, and the business is not closed, does `POST /api/admin/businesses/:id/support-view` (owner or support role) issue
a **support token**: signed with `PLATFORM_JWT_SECRET` but audience `ezitrd-support` and `use: support`, so it is neither
a business nor a console token (tested all ways); claims = staff id + name, tenant id, grant id; at most 15 min and never
past the grant; renewed by `POST /api/admin/support/renew` (staff still active with an authenticator, grant still open).
Business routes accept it in `route.ts` (`runSupportRoute`): **GET only** (anything else 403 `SUPPORT_READ_ONLY` before the
database is touched), the grant is re-checked inside the request's `withTenant` transaction (ended / expired / another
business = 404; RLS applies as always), `noSupport` routes (the whole-business export) = 404, the stand-in user has every
permission but no `app_user` row and `ctx.audit` / after-commit work throw. Every request is written to the business's
`support_access_log` (path without query string) and, through `Deps.onSupportView` (platform pool), to `platform_audit`
(`support.view`) before the handler runs: if either write fails the page is not shown. Opening the view writes both audit
logs (`support_access.open` / `support.open_view`). The browser keeps the token only in that tab's sessionStorage; the
console passes it in the URL fragment (never sent to a server or logged). Tests: `support-access.int.test.ts`, tenancy
suite "support access granted by A gives nothing in B" (incl. every non-GET route refused), `e2e/admin.e2e.ts` test 9.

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
| `closed` | nobody can sign in, refresh or use a link (the lookups never return it); data retained per retention policy (OPEN) then deleted by a reviewed procedure |

Trial limits (users, stores, items, documents per day) are enforced in the API, never only in the UI.

## 5. Signup hardening (D-17, built as D-147)
Signup runs on the paths in `APEX_PATHS` (`packages/api/src/platform/apex.ts`; D-152: by path, no host check), in `packages/api/src/platform/apex.ts` + `signup.ts` on the **platform** connection (no tenant exists yet). Flow: form -> zod (`packages/shared/src/signup.ts`; no address field since D-152) -> honeypot -> per-IP limit (10/h) and per-email limit (5/h, counted in `signup_attempt`) -> internal workspace code = business name + 4 random characters, under an advisory lock, never reserved (`reserved_subdomain`), a tenant's or held by an open `pending_signup` -> `pending_signup` (token stored as SHA-256, 24 h; **no password**) -> email link to `<apex>/signup/confirm` -> the person **presses a button** (POST; a GET never confirms, mail scanners open links) -> one platform transaction: trial = tenant (`trial`, `trial_ends_at` +30 d) + `provision_tenant_defaults` + first Admin with an invite + audit + row consumed; paid = email confirmed, signup held 14 days, workspace created only by `pnpm billing:activate` after the payment is confirmed. The Admin chooses the password on `/accept-invite` (the token names the business). "Find my workspace" was removed (D-152): the sign-in finds the business from email + password. CAPTCHA provider still not chosen (honeypot + limits for now); disposable-email blocklist not built.

## 6. Files and branding
Logo upload: allow PNG/JPEG/SVG-sanitised (or reject SVG initially), ≤ 1 MB, re-encode raster images, strip metadata, store at `tenants/<tenant_id>/logo-<hash>.<ext>`. Serve through a route that checks tenant context (or signed URLs with short expiry). Never trust file names or MIME from the client.
**As built:** SVG rejected; PNG/JPEG re-encoded to PNG ≤ 512 px; key `tenants/<tenant_id>/logo-<hash>.png` built by the server. The file is a row of `tenant_file` in the database (D-135, `tenant_id` + RLS), read and written inside the request's tenant transaction; `GET /api/branding/logo` (signed in, D-152) serves only the logo of the token's own tenant; there is no public logo URL. Tests: §8 item 8 in `packages/api/test/api.tenancy.test.ts` (B cannot read or write A's file row; a replaced/removed logo's row is deleted).

## 7. Data protection and operations
- TLS everywhere; HSTS. One address (D-152), so one ordinary certificate; no wildcard DNS or certificate.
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
5. The tenant comes only from the signed token (D-152): a forged or re-signed token with B's `tid` → 401; a token of A with an id of B → 404; Host / X-Forwarded-Host change nothing.
6. Pooled-connection test: run requests for A and B interleaved on a pool of size 1; assert no context bleed.
7. `assert_rls_coverage()` passes after all migrations; CI fails if a new table lacks policy or grants.
8. Files: A cannot fetch B's logo/attachments by path guessing.
9. Background jobs: reminder generation for A creates notifications only under A. **As built (Phase 5):** `packages/api/src/platform/jobs.ts` lists tenant ids on the platform pool and processes each tenant in `withTenant`; tests: "§8.9 reminder generation for A writes only under A" in `api.tenancy.test.ts` and "scheduled job: every tenant, each on its own" in `insight.int.test.ts` (every notification's entity belongs to its own tenant). Notification visibility is checked on the server per kind (D-137).
10. `ezitrd_app` cannot read `platform_admin`, cannot insert into `tenant`, cannot UPDATE/DELETE history tables (privilege tests).
11. Role/permission tests: each endpoint × each preset role matrix (allowed/forbidden), generated from the route metadata.

## 9. Threats to keep in mind (not exhaustive)
IDOR; mass assignment (client sets `tenant_id` or `status`); SQL injection (parameterise everything); JWT misconfiguration (pin algorithm, short expiry, key rotation); host-header injection (the host chooses nothing since D-152, but it still must not reach links: email links use `PUBLIC_WEB_URL`); CSV/formula injection in exports; open redirects after login; SSRF in any future URL fetcher; timing leaks in login and tenant resolution; privilege escalation by editing own role; stale permission cache after role change; noisy-neighbour (one tenant's heavy report starving others — add statement timeouts and per-tenant rate limits).
