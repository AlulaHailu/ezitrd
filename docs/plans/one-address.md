# One address for every business (D-152)

Owner, 2026-12-02: "Since the system will be open for new tenants that get registered automatically, creating one
subdomain for each would not be possible. So, leave the subdomain idea and identify the tenants and their staff by
their username and password."

Why: AletCloud's app platform serves only the hostnames attached to the app (`ezitrd.com`, `www`); `*.ezitrd.com`
gets Alet's "Coming soon" page and their `*.app.aletcloud.com` certificate (checked 2026-12-02). Self-signup cannot
wait for a hand-added domain per business.

## The rule after this change

- Everything is on **one address**: `https://ezitrd.com` (landing at `/`, the app at `/login`, `/dashboard`, …).
  The `Host` header no longer chooses a tenant.
- **The username is the email address** (as today: invites and password resets go to it).
- Where the tenant comes from, request by request (never from a value the client chooses):

| Request | Tenant from |
|---|---|
| signed-in API calls | the verified access token (`tid`, signed with `JWT_SECRET`) |
| sign-in | the tenants where an active user has that email **and** the password matches |
| refresh, sign-out | the tenant of the refresh-token row (looked up by the token's hash) |
| reset password, accept invite | the tenant of the one-time token row (looked up by its hash) |
| forgot password | every tenant where an active, verified user has that email (one email per business) |

- The lookups that must run before a tenant is known are four small `SECURITY DEFINER` functions (owner
  `ezitrd_platform`, EXECUTE for `ezitrd_app` only), like the existing `resolve_tenant()`. They return tenant ids
  only. Everything after the lookup still runs inside `withTenant` with RLS, exactly as now.
- **Same email in two businesses** (allowed today: `UNIQUE (tenant_id, email)`): the password is checked in each.
  One match signs in. Several matches answer "choose a business" with the names of only those businesses; the
  browser sends the choice back with the password, which is checked again. Nothing is shown before the password
  is right.
- A browser is signed in to **one business at a time** (one host = one refresh cookie). Signing in to another
  replaces the session; an open tab of the first business notices on its next refresh and goes to the dashboard.
- Sign-in pages show EziTrd's own name and logo (no business is known yet); after sign-in the app shows the
  business's name, colour and logo. The logo is fetched with the access token (no public logo URL any more).
- `tenant.subdomain` stays as an internal unique **workspace code** (CLI commands, export file name), generated
  at signup from the company name. Signup no longer asks for an address.
- Cross-tenant ids in URLs still answer 404. All cross-tenant tests stay; tests that relied on "token of A on the
  host of B" become "token of A, id of B".

## Steps (test first, ESTIMATED 2–3 sessions)

1. **Database:** migration 0023 with `resolve_tenant_by_id`, `login_tenants`, `session_tenant`,
   `auth_token_tenant`; DB tests (app can call them, they return ids only, closed tenants never).
2. **Server:** `handle.ts` without hosts (signup routes by path); `runRoute` takes the tenant from the token or
   from the route's lookup; sign-in with the business choice; forgot password across businesses; branding and
   logo for signed-in users; `PUBLIC_WEB_URL` replaces `PUBLIC_WEB_URL_TEMPLATE`; `BASE_DOMAIN`,
   `TRUST_FORWARDED_HOST` and find-workspace removed; signup without an address. API tests rewritten without hosts.
3. **Web:** sign-in with the business choice, EziTrd branding on sign-in pages, logo by token, Settings without
   "workspace address", landing "Log in" → `/login`, signup form without the address field, `/workspace` removed
   (redirects to `/login`).
4. **Browser tests** all on `localhost:3100`; go-live rehearsal; scripts (`load-check`, seeds, `tenant:create`).
5. **Docs** (01, 02, 03, 05 §2, 06, 07, deploy, CLAUDE.md) and the **AletCloud settings** (`PUBLIC_WEB_URL`,
   remove the old variables) — redeploy only with the owner's yes.

## Progress

- 2026-12-02 (session 33): step 1 done; step 2 done in the server code and the tenancy suite (tenancy + DB + unit
  tests pass). Left in step 2: rewrite the host-based cases in `auth.int`, `signup.int`, `users.int`, `idle.int`,
  `http.int`, `insight.int` (digest link), `language.int`. Steps 3–5 not started. See CLAUDE.md Status 3u.
- 2026-12-02 (session 34): **step 2 finished** (the seven API test files rewritten without hosts; 1,500 tests pass).
  **Step 3 done in code, not yet tried in a browser:** sign-in with "Choose a workspace" (`login/page.tsx`,
  `session.tsx` `signIn(email, password, workspaceId?)`), EziTrd name/logo/tagline on the sign-in pages
  (`AuthFrame.tsx`, `usePublicInfo()`), business branding from `/api/me` and the logo fetched with the token
  (`lib/branding.tsx` `useBranding()`/`useLogo()`, `blobUrl()` in `lib/api.ts`), a tab reloads to /dashboard when
  another tab signed in to another business (`setSession` in `lib/api.ts`), Settings without "Workspace address",
  landing: "Log in" links to /login (address popup, top strip, "Find my workspace" and the signup address field
  removed; texts 40/122/142/p8 changed in English and Amharic), confirm page shows the business name, `/workspace`
  redirects to /login, `site/workspace.html` deleted, `server/site.ts` serves the pages on every request. New/changed
  screen texts (Amharic drafts for the owner): `login.list.chooseWorkspace`, `chooseWorkspaceHint`,
  `useAnotherEmail`, `authFrame.tagline`, `authFrame.thisWorkspaceIsSeparateFrom`. Lint, both typechecks, shared
  tests pass. **Next: step 4** (browser tests on `localhost:3100` instead of `<sub>.localhost`: `e2e/global-setup.ts`,
  `e2e/support/helpers.ts` signIn with a workspace choice where the email is shared, every `*.e2e.ts` that builds a
  tenant URL, `landing.e2e.ts` for the removed address field / popup; then the scripts), then step 5.
- 2026-12-02 (session 36): **step 4 done.** Browser tests all on `http://localhost:3100` (`e2e/support/helpers.ts`
  `url(path)`, `signIn` picks the business by name when the shared e2e email opens both; state has each business's
  name); new tests: "one email in two businesses: choose one" (catalog), server tests by token (same URL, two
  businesses, Host / X-Forwarded-Host ignored; logo only with the token, 401 without), landing without the address
  field (two signups with the same business name get two workspaces; `/workspace` -> `/login`). The browser run found
  a real bug, fixed: the side menu stayed without the business name/logo after a full page load (`useBranding` asked
  `/api/me` before the session was restored; a 401 without a token is not retried) -> it now waits for the session,
  and Settings sends `BRANDING_CHANGED` so a new name/colour/logo shows in the menu at once. Scripts: `load-check.mjs`
  (fetch, no Host; `--tenants` = business names, default every business the email opens), `load-seed.ts`,
  `demo-seed.ts` (sign in with `workspaceId`), `go-live-rehearsal.sh` (no Host headers; "the address chooses no
  business" checks), `tenant:create` (`--subdomain` optional, prints `sign in: <PUBLIC_WEB_URL>/login`).
  **Step 5 done in the repo:** docs 01, 02 (D-12, D-129 (a), D-145, D-147 marked), 03, 05 §2/§5/§6/§7/§8, 06, 07,
  ops/deploy, ops/load-check, user guide, CLAUDE.md, `.env.example`. **Left: the AletCloud settings** (add
  `PUBLIC_WEB_URL=https://ezitrd.com`, remove `BASE_DOMAIN`, `PUBLIC_WEB_URL_TEMPLATE`) together with the redeploy of
  this code, after the owner's yes to commit, push and redeploy. Run `pnpm db:migrate` (0023) on the Alet database first.
