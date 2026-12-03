# Platform admin console: design and build plan

Status: **Plan accepted by the owner (2026-12-02); answers to §6 recorded there and worked into the sections below.**
Nothing built yet. Mockup: `docs/mockups/platform-admin.html` (open it in a
browser; sample data, invented businesses). Roadmap: Phase 6 "platform admin console" (`docs/07-roadmap.md`),
screens list `docs/06-screens.md`, brief `docs/01-product-brief.md` ("Not yet drawn in mockups").

## 1. What it is for

One place where the EziTrd owner runs the business of EziTrd:

1. **Today's work:** paid signups waiting for activation, trials ending, subscriptions running out, payments to record.
2. **Businesses (tenants):** find any business, see its status, plan, paid-until date, users and how much it uses
   EziTrd; extend a trial, change plan, put it read-only, close or reopen it.
3. **Income:** what was collected per month, recurring income per month (MRR), by plan, who is overdue; a CSV for the
   accountant.
4. **Plans and prices**, platform defaults (tax rates, D-126).
5. **System health:** the `ops:check` results (DB size, connections, backup age, last job run, email) on a page.
6. **Staff and audit:** who can sign in to the console, and a log of everything done in it.

Today all of this is CLI only (`tenant:create`, `billing:activate`, `ops:check`) and needs the internal workspace code,
which since D-152 is not something the owner can know (it is "business name + 4 random characters"). The console
replaces the CLI for daily work; the CLI stays for emergencies.

## 2. Design principles (why it looks the way it does)

- **An inbox first, charts second.** The home page opens on "Needs attention": every row is a thing to do, with the
  button to do it in the row. Good SaaS consoles (Stripe, Paddle, Chargebee) work this way: the owner opens it once a
  day, clears the list, done.
- **The business, not the table.** Search by business name, Admin email or phone, from every page (one search box,
  `/` shortcut). A business page has everything about that business on one screen.
- **Metadata, not their books.** The console shows a business's account facts (status, plan, payments, users, counts:
  items, stores, documents this month, last activity, storage). It **never** shows their sales, customers, prices or
  stock. Their trade data is theirs; this also keeps the platform role's reach (D-150) out of the screens. Support
  access to a business's data is a separate, later step with the business's consent (§6, owner question 1).
- **Money is recorded, not inferred.** Every payment is a row (`subscription_payment`) with amount, date, method,
  reference and who recorded it. Income pages add up those rows only. Today `billing:activate` writes the
  subscription and an audit entry but **no payment row** (found while planning): step 2 fixes that and backfills
  the existing activations from the audit log.
- **Every action is confirmed and logged twice:** in the platform audit log (who, what, before/after, IP) and in the
  business's own audit log ("EziTrd changed status to read-only"), so the business can see it too.
- **Same look as the app** (Inter, `--brand` green, cards, D-146), but a dark sidebar with an "EziTrd Admin" label so it
  is never mistaken for a business's workspace.
- **English only.** Amharic (D-149) is for business users; the console has one user for now.

## 3. Screens

Left menu: **Overview · Businesses · Signups · Income · Plans · System · Audit log** (+ Staff, owner only). Global
search on top.

### 3.1 Overview (home)
- **Tiles:** MRR (monthly recurring income: active monthly plans + yearly / 12), collected this month (vs last
  month), paying businesses, trials (and how many end within 7 days), read-only / overdue, new signups (7 days).
- **Needs attention** (sorted by urgency, each with its action):
  - paid signup confirmed, waiting for payment → *Record payment & activate*;
  - trial ends within 7 days → *Open* / *Extend trial*;
  - paid period ends within 7 days, or ended → *Record payment*;
  - business read-only because the trial ended, with recent sign-in attempts (a likely buyer) → *Open*;
  - system warning from `ops:check` (backup older than 26 h, DB > 80 %, a job not run) → *System*.
- **Income per month** (bar chart, 12 months, hover value, "Show as table").
- **Signup funnel (30 days):** started → email confirmed → first sign-in → first sale posted → paid.

### 3.2 Businesses
Table: business (name + Admin email), status chip, plan, trial end / paid until, users, last activity, created,
monthly value. Filters in one row: status, plan, "ends within 7 days", "no activity 14 days". Saved views as tabs:
*All · Trials · Paying · Overdue · Read-only · Closed*. Click a row → business page. CSV download.

### 3.3 Business page
Header: name, status chip, plan, paid until / trial end, buttons **Record payment**, **Extend trial**, **More ▾**
(change plan, set read-only, close, reopen).

Tabs:
- **Summary:** Admin name, email, phone, language, created, signup type (trial / pay first); usage vs plan limits
  (users, stores, items, once limits exist, Q4); activity (last sign-in, documents this month, storage).
- **Subscription & payments:** periods and payments, newest first; record a payment here.
- **Users:** name, email, role, status, last sign-in. Actions: resend invite, send a password-reset email **to the
  user's own address** (the console never sets or sees a password), unlock after lockout.
- **Notes:** internal notes and follow-up dates ("called, pays Friday"); a follow-up date puts the business on the
  Overview list that day.
- **History:** the platform audit entries for this business.

Dangerous actions (read-only, close) ask for a reason and the business name typed again. Close = status `closed`;
data is kept (deletion rules are Q5, owner).

### 3.4 Signups
Tabs: *Waiting for payment* (confirmed paid signups, held 14 days, D-147), *Not confirmed* (email link not clicked,
24 h), *Blocked* (honeypot / rate limit counts from `signup_attempt`, totals only). Actions: record payment &
activate, resend confirmation, discard.

### 3.5 Income
- Collected per month (bars) and MRR per month (line, separate chart; never two scales on one chart).
- Breakdown by plan and by period (monthly / yearly).
- Payments table: date, business, plan, period, amount, method (manual / Chapa later), reference, recorded by. Filter by
  month; **CSV for the accountant**.
- **Overdue:** businesses whose paid period ended and that have not paid (amount they would owe).
- A payment recorded by mistake is **voided** with a reason (new row state, never deleted), like customer payments
  (D-113).
- **VAT (owner, 2026-12-02):** EziTrd is not VAT-registered yet; plan prices are **VAT-exclusive**; once registered,
  VAT is added on top of the price for the business. Built as a platform setting, not code:
  - *Not registered* (today): a grey note on Income and in the payment dialog: "EziTrd is not VAT-registered: no VAT
    is charged". Payments carry `vat_amount = 0`.
  - *Registration watch:* Income shows the last 12 months' collected total against a **VAT registration threshold**
    the owner enters in Platform settings (empty by default; the legal figure is for the accountant to confirm, we do
    not put one in code). From 80 % of it, a warning goes on the Overview "Needs attention" list.
  - *Registered:* the owner turns it on with the VAT number, the date it applies from and the rate: **15 % to
    start (owner, 2026-12-02), editable**; stored as data (seeded 15 by the migration), never in code. A rate change
    applies from a date the owner enters; payments already recorded keep the rate they were recorded with. From that date the payment dialog shows price + VAT = total, the payment
    row stores net, VAT and total, Income shows "VAT collected" per month and the CSV has the three columns. Payments
    before the date are never changed. A banner on Overview until it is set: "VAT registered from <date>: check that
    your price list and receipts show VAT".
  - Whether a receipt / invoice for the subscription must be issued in a set format is OPEN (accountant, like Q15).

### 3.6 Plans
Plans with monthly / yearly price and limits (users, stores, items; limits OPEN, Q4). Editing a price affects only
new periods; existing subscriptions keep what they paid. Platform tax defaults (VAT 15 %, withholding 3 %, D-126) in
the same page. Owner role only, audited.

### 3.7 System
The `ops:check` results live (DB size vs plan, connections, disk if known, stock-ledger check, backup age), last run of
each scheduled job (reminders, digest, trial end, purge), email (last send ok / failed, `mail:check` summary), app
version (commit) and uptime.

### 3.8 Audit log and staff
- Audit log: every console sign-in (ok and failed) and action: time, staff member, action, business, before/after, IP.
  Filter by staff, business, action. Append-only.
- Staff (owner only): add a staff member (invite link), role, 2-step status, active sessions, deactivate.

### 3.9 Support access to a business (owner, 2026-12-02: with the business's consent)
- In the business's **Settings → Support access**, its Admin presses "Let EziTrd support see my data for 24 hours"
  (optionally with what the problem is). Only a user with `settings.manage` can do it; it can be ended at any time.
- While a grant is open, the business page in the console shows **"Open read-only view (ends 14:20 tomorrow)"**.
  It opens the business's own screens, **read-only**: every non-GET request is refused on the server, whatever the
  screen shows. No grant, ended grant or closed business = 404.
- The business sees a banner on every page while the grant is open ("EziTrd support can see your data until …
  [End now]") and a list of what support opened (screen + time) afterwards in Settings → Support access.
- Every page support opens is logged in both audit logs. Support staff need the `support` or `owner` role.
- Technically: the grant is a row in the business (`support_grant`, tenant table with RLS: tenant id, granted by,
  from, until, ended at). The console asks for a short-lived (15 min, renewable while the grant lasts) **read-only
  token for that business**, issued only on the platform side after checking the open grant; the token carries
  `support: true`, the staff id and the grant id. The normal `withTenant` path runs with it (so RLS still applies),
  the route wrapper refuses writes for support tokens, and every request with such a token is audited.

### 3.10 Grace and the end of a paid period (owner, 2026-12-02: 3 working days)
- When a paid period ends without a new payment, the business goes to **grace** for **3 working days**, then to
  **read-only** (records kept; payment, export and sign-in still work, as today for an ended trial).
- Working days = days that are neither a weekly rest day nor a public holiday. **Decided (Claude): rest day =
  Sunday** (Platform settings, changeable). **Public holidays are a list the owner keeps in Platform settings**
  (several Ethiopian holidays move every year, e.g. Eid dates follow the moon, so they cannot be computed safely);
  the console warns in the "Needs attention" list when next year's list is empty.
- Grace start, the read-only date and each change are shown on the business page and logged; the business sees a
  banner during grace ("Your plan ended on …; read-only from … unless paid"). The job runs with the other scheduled
  jobs (D-140), on Addis Ababa dates.
- Closed businesses' data retention and deletion stays OPEN (Q5, second half).

## 4. Security design

The console can change every business's status and money, so it is the most valuable thing to break into.

| Rule | How |
|---|---|
| Own address | **`ezitrd.com/admin`** (owner, 2026-12-02: no extra hostname). Console pages under `/admin`, API under `/api/admin/*`. Separate cookies: own names (`__Secure-ezitrd_admin_*`), `Path=/admin` and `/api/admin`, `SameSite=Strict`, `HttpOnly`. What really keeps the two apart is the token, not the path: separate secret and audience (next row), so a business cookie sent to `/api/admin` and a console cookie sent to a business route are both refused (tested). `/admin` is left out of the landing page, sitemap and search engines (`noindex`). |
| Own accounts | `platform_admin` table (exists since 0001), separate from `app_user`. A business user can never become staff by any API. |
| Own tokens | Separate signing secret (`PLATFORM_JWT_SECRET`) and audience `platform`. Tests: a business token is refused by every console route, a console token by every business route. |
| 2-step sign-in required | Password (Argon2id, as D-128) **plus** a 6-digit code from an authenticator app (TOTP). No code set up = no access. 10 one-time recovery codes. `totp_secret` encrypted with a key from the environment. |
| Short sessions | 15-min idle sign-out (as D-83), 8 h maximum, refresh rotation (as tenants). |
| Rate limits, lockout | 5 failed sign-ins per 15 min per account and per IP; alert email to `OPS_ALERT_EMAIL` on a lockout. |
| Roles | `owner` (everything) and `support` (read; notes; resend invite / reset email; open a consented read-only view; no money, plans, status, settings or staff). **Both built in step 1** (owner: support will be needed soon). Checked on the server per route, like `requirePermission`. |
| Database | Platform pool only, code only under `packages/api/src/platform` (existing `lint:tenancy` rule). Every action in one transaction with its platform audit row and the business's `audit_log` row. Platform role still cannot change history tables (0007). |
| No business data | Console queries read only `tenant`, `subscription*`, `plan`, `pending_signup`, `app_user` (name, email, role, status, last sign-in), counts, and the console's own tables. A test fails if a console route selects from a trade table other than counts. |
| Headers | Same CSP / HSTS / no-store as the app (D-145, D-129); `X-Robots-Tag: noindex`. |

New tables (migration 0024, platform-level, no `tenant_id`, allow-listed in `assert_rls_coverage()` like `plan`;
`ezitrd_app` gets **no** privileges on them): `platform_admin` gets `role`, `totp_enabled_at`, `failed_count`,
`locked_until`, `last_sign_in_at`; `platform_session`; `platform_recovery_code`; `platform_audit` (append-only:
UPDATE/DELETE revoked); `tenant_note` (tenant id + text + follow-up date, platform only). `subscription_payment` gets
`reference`, `recorded_by`, `note`, `voided_at/by`, `void_reason`, `period` (month / year), `net_amount`,
`vat_amount`, `vat_rate_pct` (0 while not registered). `platform_setting` (one row: VAT registered, VAT number,
from date, rate (seeded 15 %, editable), registration threshold, weekly rest day) and `platform_holiday` (date + name). `tenant` gets
`grace_ends_at`. Support access adds `support_grant` (tenant table, RLS) in step 7.

## 5. Build plan (test first, one step per commit)

ESTIMATED **5–6 sessions** for steps 1–6, plus step 7 (below).

| Step | What | Tests first | ESTIMATED |
|---|---|---|---|
| 0 | Owner answers §6 (done 2026-12-02); D-153 updated. **Starts after D-152 (one address) is finished**: the console sits on the same routing and the D-152 work is still open in the working copy. | n/a | — |
| 1 | **Accounts and sign-in.** Migration 0024; `pnpm admin:create --email --name` (prints a one-time setup link: password + authenticator); `/api/admin/auth/*` (sign-in, 2-step, refresh, sign-out); roles `owner` + `support`; platform audit. Web: `/admin` route group with its own layout, sign-in and setup pages. | business token refused on `/api/admin/*`, console token refused on business routes; no TOTP = no access; lockout; idle sign-out; support refused on owner routes; audit rows; `ezitrd_app` cannot read the new tables | 1–1.5 sessions |
| 2 | **Money is recorded, period end handled.** `recordPayment()` on the platform side: payment row (net, VAT, total) + subscription period + status `active` in one transaction (the current `activatePlan` logic moves here; `billing:activate` calls it). Void a payment. Backfill payment rows from past `tenant.activate` audit entries. VAT setting (off). Job: period ended → grace 3 working days (Sunday + holiday list) → read-only. | amounts in decimal strings; VAT off = 0, on = net + VAT from its date only; void; backfill; working-day count across a Sunday and a holiday; grace → read-only; payment during grace → active; both audit logs | 1 session |
| 3 | **Read screens.** Overview (tiles, Needs attention, income chart, funnel), Businesses list + filters, Business page (summary, subscription, users, history), Signups, System (reuse `ops-check.ts`), Audit log. | MRR and collected figures on a hand-computed fixture; Needs-attention rules; no trade-table reads; support role sees no money buttons | 1.5 sessions |
| 4 | **Actions.** Record payment & activate, extend trial, change plan, read-only / close / reopen (reason + typed name), resend invite, reset email, unlock, notes + follow-ups, discard / resend signup. | each action: transaction, both audit rows, refused for `support`, refused on a closed business where it makes no sense | 1 session |
| 5 | **Income and Plans pages**, CSV exports; Platform settings (VAT, threshold, rest day, holidays); staff page (invite, deactivate). | CSV totals = page totals; price change does not touch existing subscriptions; threshold warning at 80 % | 0.5–1 session |
| 6 | **Browser tests** `e2e/admin.e2e.ts` (sign-in with a generated TOTP code, activate a paid signup, extend a trial, read-only then reopen, business sees the change, business session cannot open the console); docs 02/05/07, user guide for the console; deploy with `PLATFORM_JWT_SECRET` and the TOTP key set. | — | 0.5 session |
| 7 | **Support access with consent (§3.9).** Migration (`support_grant` + RLS); business Settings → Support access (grant, end, list of what was opened; `en.ts` + `am.ts` texts); banner; platform-side read-only token; write refusal in the route wrapper; audit in both logs. | no grant / ended / other business = 404; any write with a support token refused; banner shown; every opened page audited in both logs; tenancy suite: a grant for A gives nothing in B | 1–1.5 sessions |

Total ESTIMATED **6–8 sessions** with step 7.

**Later (not in this plan):** trial-ending emails; Chapa payments flowing into the same payment rows; plan limits
enforced (Q4); an announcement banner to all businesses (maintenance notices).

Memory: the console adds a few pages and queries; no new dependency except a small TOTP helper (written in-house with
`node:crypto`, ≈ 40 lines, RFC 6238, no package). Within the 512 MiB app (D-136).

## 5a. Progress

- **Step 1 built (2026-12-02), test first.** Migration 0024 (see its README row). `packages/api/src/platform/admin/`:
  `totp.ts` (RFC 6238 in-house, replay-proof), `tokens.ts` (console JWT: own secret + audience `ezitrd-platform`, kinds
  `access` / `mfa`; AES-256-GCM for authenticator secrets), `accounts.ts` (`createAccount`, `writePlatformAudit`),
  `handler.ts` (`/api/admin/*`: `auth/login`, `auth/verify`, `auth/refresh`, `auth/logout`, `auth/activity`,
  `auth/setup/start|finish`, `me`, `staff` (owner only)), `create-account-cli.ts` (`pnpm admin:create`). Wired in
  `handle.ts` (`opts.admin`) and `runtime.ts`; **off (404) unless `PLATFORM_JWT_SECRET` and `PLATFORM_TOTP_KEY` are set**
  (config refuses short, equal-to-`JWT_SECRET` or equal-to-each-other values). Web: `/admin/login` (password, then code),
  `/admin/setup` (one-time link), console shell with Overview + Staff (`apps/web/src/app/admin`, `lib/admin-api.ts`,
  `lib/admin-session.tsx`; English only, excluded from the `no-screen-text` rule). Tests: `totp.test.ts`, `tokens.test.ts`,
  config tests, `admin-auth.int.test.ts` (24), `e2e/admin.e2e.ts` (4, screenshots in `test-results/admin/`).
- Decided while building (Claude): refresh cookie path is `/api/admin/auth` (narrower than the plan's `/api/admin`; only
  refresh/logout need it, every other call uses the Bearer token); name `__Secure-ezitrd_admin_rt` over HTTPS. The attempt
  that triggers the lockout answers 429 LOCKED (the first four answer 401). Per-IP limits: 10 sign-in and 10 code attempts
  per 15 min, 20 setup calls per hour (in memory, one process). No grace window on refresh rotation: an old refresh token
  used again ends the whole session (the console has few users; two tabs refreshing at once would sign one out).
  `admin:create` for someone who has finished setup is refused (a lost authenticator needs a deliberate recovery step,
  **not built yet**: for now a database fix by the owner). The setup page shows the key as text and an `otpauth://` link,
  **no QR code** (would need a library; ESTIMATED 1 hour if wanted).
- Not in step 1: platform audit **screen** (step 3), staff invite from the web (step 5), TOTP reset by an owner.
- **Step 2 built (2026-12-02), test first.** Migration 0025 (see its README row). `packages/api/src/platform/billing.ts`:
  `recordPayment` / `recordPaymentInTx` (payment row with net, VAT, total + paid period + status `active` + both audit
  logs, one transaction; `billing:activate` -> `activatePlan` calls it, new `--reference` / `--note`), `voidPayment`
  (reason required, row kept, period cancelled), `runPeriodEnd` (called from `runJobsOnce`; Addis Ababa dates; summary
  has `graceStarted`, `graceEnded`), `working-days.ts`. Tests: `working-days.test.ts` (6), `billing.int.test.ts` (16).
  Decided while building (Claude): default period start = end of the current paid period (early renewal), else the
  payment day; grace counts working days from the first unpaid day inclusive, `grace_ends_at` = last grace day, read-only
  from the day after; void does not change status itself (the next job run starts grace if nothing else covers today);
  businesses that never had a subscription (hand-made, trials) are never moved by this job; VAT applies when the
  payment date (Addis Ababa) >= `vat_from`. **Backfill checked by hand** on a rolled-back scratch case (one row, second
  run adds none), not by an automated test (the migration runs on an empty database in tests). Not built: the settings
  screen/API for VAT, holidays, rest day (step 5; for now set in the database), the console screens (steps 3-5).
- **Step 3 built (2026-12-02), test first.** `packages/api/src/platform/admin/read.ts` (platform pool only; trade tables
  only in `count(*)` / `SELECT 1` and a test reads the file to enforce it): `overview` (MRR = sum of current paid
  periods' monthly value, a year's net / 12 rounded; collected = paid, not voided, by Addis month; paying, trials,
  grace/read-only, new businesses 7 days; 12-month income; 30-day signup funnel), `attentionItems`, `businessList`
  (views, plan, search with `%`/`_` as letters, ends within 7 days, no activity 14 days; newest 200), `businessDetail`,
  `signupLists`, `auditLog`. Routes in `handler.ts`: `GET /api/admin/overview|businesses|businesses/:id|signups|system|audit`.
  Web: Overview, Businesses (+ business page: Summary, Subscription & payments, Users, History), Signups, System, Audit log.
  Tests: `admin-read.int.test.ts` (13: figures as before/after differences of a hand-computed fixture, void, funnel,
  attention rules and order, filters, role rules, token separation, no-business-data), `e2e/admin.e2e.ts` (5).
- Decided while building (Claude): **support** sees no money anywhere (MRR, collected, income chart, monthly value,
  payments tab are absent; the server returns null) and cannot open the audit log (403); owner sees all. "New
  signups (7 days)" became **new businesses (7 days)** (signup rows are purged). Needs-attention list adds `ops:check`
  warnings (shown first) and ends with "read-only but someone signed in within 7 days". Not recorded yet, so not shown:
  last run of each scheduled job and the last mail result (System page says so). Not built: CSV downloads (step 5),
  saved "tabs" are fixed views (not user-saved), the console's actions (step 4).

- **Step 4 built (2026-12-02), test first.** Migration 0026 (`tenant_note`, platform-only; column `business_id`, not
  `tenant_id`, so the coverage lint does not expect tenant RLS on it). `packages/api/src/platform/admin/actions.ts`; each
  action is one platform transaction with the business's `audit_log` row and the console's `platform_audit` row; emails
  go out after the commit (the reply says `emailSent: false` if they failed). Routes: owner: `POST businesses/:id/payment`
  `extend-trial` `change-plan` `status` (`to`: read_only / closed / reopen), `POST payments/:id/void`,
  `POST signups/:id/discard|resend|activate`; owner and support: `GET|POST businesses/:id/notes`, `POST notes/:id/done`,
  `POST businesses/:id/users/:userId/resend-invite|reset-email|unlock`. Web: business page buttons (Record payment, Extend
  trial, More: change plan / set read-only / close / reopen), Void on a payment, per-user actions, Notes tab, signup
  actions; one in-app dialog (`lib/admin-dialog.tsx`), no browser pop-ups. Tests: `admin-actions.int.test.ts` (15),
  `e2e/admin.e2e.ts` 6th test.
- Decided while building (Claude): read-only and close need a reason **and** the business name typed exactly; reopen needs
  a reason and returns to active (a paid period covers today), else trial (trial still running), else read-only (a closed
  business only; a read-only one with nothing paid is refused, 409). Extend trial: 1-90 days from the later of now and the
  current end; only for a trial with an end date, or a read-only business that never paid. Change plan only sets the
  plan the next payment uses; paid periods are untouched. Resend invite only before a password is chosen, reset email only
  after. User actions are refused on a closed business. `signups/:id/activate` reuses `activatePlan`, so the payment row
  carries who confirmed it. **Follow-up dates do not yet show on the Overview "Needs attention" list** (the table and
  "Mark done" exist; the list rule is step 5).
- **Step 5 built (2026-12-02), test first.** No migration. `packages/api/src/platform/admin/money.ts` (owner only, platform
  pool): `incomeReport` (12 months net / VAT / total, recurring income at each month end = a year's net / 12, by plan and
  period, the month's payments with voided rows listed but not counted, overdue = grace / read-only businesses that paid
  before + what they would owe, VAT-threshold watch), `paymentsCsv` (BOM, quoted, formula-defused, totals line = page
  totals), `getSettings` / `saveSettings` / `addHoliday` / `removeHoliday` (VAT, rest day, grace, holidays),
  `listPlans` / `savePlan` / `saveTaxDefault` (D-126 defaults), `inviteStaff` / `setStaffActive`. Routes in `handler.ts`
  (`moneyRoute`): `GET income|income/csv|settings|plans`, `POST settings`, `settings/holidays[/remove]`, `plans/:code`,
  `tax-defaults/:kind`, `staff`, `staff/:id/active`. Overview "Needs attention" now also lists due **follow-up dates** (both
  roles, until marked done) and the **VAT-threshold warning** from 80 % (owner only, only while not registered).
  Web: Income, Plans, Settings pages, Staff gets Add / Deactivate / Reactivate. Tests: `admin-money.int.test.ts` (13),
  `e2e/admin.e2e.ts` 7th test (screenshots `test-results/admin/income.png`, `settings.png`).
- Decided while building (Claude): a price change touches only later payments; deactivating a staff member ends their
  sessions at once, never yourself and never the last active owner; the invite link is emailed and shown once to the
  owner (the mail may fail); plan limits stay out (Q4 open); the tax-default name is rebuilt from the rate ("VAT 15%").
  Not built: the VAT-registered banner on Overview, a recovery step for a lost authenticator, last job runs on System.
- **Step 6 built (2026-12-02).** `e2e/admin.e2e.ts` now has 8 tests: the 8th takes a pay-first signup from the landing page,
  confirms the email, records the payment in the console (business created, Active, payment row), the first Admin takes
  the invite and signs in, then the owner sets it read-only and the business sees the banner (screenshot
  `test-results/admin/business-sees-read-only.png`). The suite signs in to the console more than the real limit (10 per
  15 min per IP), so a setting `ADMIN_LOGIN_LIMIT` (default 10) exists; only `e2e/global-setup.ts` sets it (100). **Never set
  it live.** Deploy: set `PLATFORM_JWT_SECRET` + `PLATFORM_TOTP_KEY`, run `pnpm db:migrate` (0023-0026), then
  `pnpm admin:create` (docs/ops/deploy.md). Next: step 7 (support access with the business's consent).
- **Step 7 built (2026-12-03), test first.** Migration 0027: `support_grant` (one open per business, 24 h) and
  `support_access_log` (tenant tables + RLS; both now in the data export). Business: `routes/support.ts`
  (`GET/POST /api/settings/support-access`, `POST …/end`; `settings.manage`; also while read-only; audited
  `support_access.grant` / `.end`); `/api/me` returns `supportAccessUntil` (banner + End now on every page) and, for a
  support view, `support` + `workspace`. Token: `auth/support-token.ts` (console secret, own audience `ezitrd-support`).
  Console: `platform/admin/support.ts` (`openSupportView`, `renewSupportView`, `supportGrantOf`, `supportViewAuditor`),
  `POST /api/admin/businesses/:id/support-view` (owner + support), `POST /api/admin/support/renew` (token is the
  credential, 60/min/IP), business page shows "Open read-only view (ends …)" or "not allowed by the business".
  `route.ts` `runSupportRoute`: GET only, grant re-checked per request, both logs before the handler, export refused
  (`noSupport`). Web: `/support-view#token` (tab-only sessionStorage), support banner, "Close view", no language
  switch / idle guard / heartbeat in a support view, Settings → Support access (grant with optional problem, end, list of
  screens opened: background calls hidden, repeats in a row shown once; all requests stay in the database log), texts in
  `en.ts` + `am.ts` (Amharic draft for the owner to check). Tests: `support-access.int.test.ts` (15), 3 tenancy cases,
  `e2e/admin.e2e.ts` 9th test (screenshots `test-results/admin/support-view.png`, `support-access-settings.png`).
- Decided while building (Claude): the stand-in user of a support view has every permission (it shows what the Admin
  would see, incl. costs; writes never reach a handler); a support view always uses English; pressing "allow" again while
  open does not stretch the 24 h; a support token stays usable at most 15 min after a staff member is deactivated (renew
  refuses at once; the grant check per request stops it the moment the business ends access); renewals are logged as
  `support.renew_view` in the console log only.

## 6. Owner's answers (2026-12-02)

1. **Support access:** as recommended: only when the business's Admin turns it on for 24 h, read-only, shown to them,
   logged (§3.9, step 7).
2. **Support role:** the owner uses the console alone for now, but support will be needed soon (people already want
   to ask questions): `support` built in step 1.
3. **VAT:** EziTrd is not VAT-registered yet but will be; the console must flag VAT once registered. Plan prices
   (990 / 2,490 ETB) are **VAT-exclusive**; after registration VAT is added for the businesses (§3.5). VAT rate:
   15 % for now, as the starting value, editable.
4. **Grace:** 3 working days ("non-holiday days"), then read-only (§3.10). Claude decided: Sunday is the weekly rest
   day, public holidays are a list the owner keeps.
5. **Address:** `ezitrd.com/admin`, no extra hostname.

The owner accepted the plan. Still OPEN: VAT registration threshold and subscription receipt format (accountant);
closed businesses' data retention (Q5); plan limits (Q4).
