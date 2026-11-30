# Go-live test (session 26, 2026-11-27)

Owner asked: "Test the system so it can go live". Everything below ran on the owner's PC (Windows 11, PostgreSQL 18).
CI on PostgreSQL 16 was green for the last commit (b1df286) before this session. **Nothing has run on the Alet
server yet**: that part waits on the Alet account (see "Still to do before the first business").

## Verdict
**The software is ready for the closed beta, from what can be tested on this PC.** The test found 5 problems; all
5 are fixed and covered by tests (below). Going live still needs the server steps and the owner's items at the end.

## What was tested
| Area | How | Result |
|---|---|---|
| Lint, tenancy lint, typecheck | `pnpm lint`, `pnpm typecheck` | pass |
| All automated tests (unit, integration, tenancy on real PostgreSQL) | `pnpm test` | 1,416 pass (34 files) |
| Browser tests (production build, 256 MB heap cap, 2 tenants) | `pnpm test:e2e` | 55/55 pass (incl. the new security-policy walk) |
| Known holes in dependencies | `pnpm audit --prod` | none found |
| Deploy rehearsal: brand-new database set up only with the documented commands, production build, then 40 checks against the running server | `bash scripts/go-live-rehearsal.sh` | 41/41 pass (40 + the clean reset) |

### Deploy rehearsal checks
1. Fresh database: `db:bootstrap`, `db:migrate` (0000–0019), `db:lint` (`assert_rls_coverage()`), `db:migrate` again changes nothing.
2. `next build` (production).
3. Production start with dev settings is refused, names the missing settings, and the process stops.
4. `tenant:create` makes a business; its output shows where the invite link points.
5. Production server: `/health` and `/health/db` answer 200.
6. Headers: Content-Security-Policy and HSTS on pages and API answers, `X-Frame-Options: DENY`, no `X-Powered-By`, API answers `no-store`.
7. Unknown subdomain → 404; a spoofed `X-Forwarded-Host` never changes the business (D-129).
8. Invite → set password → sign in. Refresh cookie is HttpOnly, Secure, SameSite, path `/api/auth`; no password hash in any answer; API without a token → 401.
9. Bad input: malformed JSON → 400 with no stack trace; unknown id → 404; SQL-looking id → 400; unknown page → 404.
10. 12 wrong passwords in a minute → 429.
11. `ops:check` runs; `db:backup` makes a dump; `db:restore-drill` restores it into a throwaway database and checks it.
12. No unhandled error in the server log; scheduled jobs start with the server.

## Problems found and fixed (D-145)
1. **A forgotten setting on the server fell back silently to a dev value.** Example: without
   `PUBLIC_WEB_URL_TEMPLATE`, invite and reset emails linked to `http://<name>.localhost:3000`; without
   `MAIL_TRANSPORT`, emails were only written to the log. Now a production start refuses and lists every missing or
   dev setting (`packages/api/src/config.ts`, 18 tests in `config.test.ts`).
2. **A refused start left a half-alive server** answering 500 to everything (the platform would see "running").
   Now the process stops with the list, so Alet shows a failed start with the reason.
3. **No Content-Security-Policy and no HSTS.** Added for production builds (`apps/web/next.config.ts`). A new
   browser test walks the main screens and fails on any policy violation; it found problem 4.
4. **zod's eval probe** caused a policy violation on every page (harmless, but it would hide a real one). zod now
   runs `jitless`.
5. **`tenant:create` from the owner's PC with the dev `.env`** would send the first Admin's invite to the local
   Mailpit with a localhost link: the business would never get it. It now prints where the email went and where the
   link points; the deploy doc says to run commands against the live database with the production settings.

Also fixed: a flaky export test (it assumed its customer was the first row; rows are ordered by random uuid and
every business also has a "Walk-in customer"). Build folders `.next-*` are now ignored by Git and both linters.

## Still to do before the first business (cannot be done on this PC)
| # | What | Who |
|---|---|---|
| 1 | Alet account; test that managed PostgreSQL allows our 3 roles (deploy blocker 1 in `docs/ops/deploy.md`) | Owner opens the account; Claude tests |
| 2 | Wildcard `*.ezitrd.com` with HTTPS on the Alet app (else one domain per business by hand) | Ask Alet / test |
| 3 | Deploy, then on the server: this rehearsal's checks, the three load runs (B6), a restore drill (B3), memory under load (Linux) | Claude, once 1 is done |
| 4 | Email sending account + SPF/DKIM on `ezitrd.com`; then send a real invite to a Gmail and an Ethiopian address (B4) | Owner (account), Claude configures |
| 5 | Where the nightly backup runs and the off-site copy (Alet scheduled job, or the owner's PC) | Owner decides |
| 6 | Uptime monitor on `/health/db` (any free service), alerts to the owner's phone/email (B5) | Claude sets up after deploy |
| 7 | Beta agreement, price, support address/phone in the user guide (B8, B9) | Owner |
| 8 | Accountant check before a business turns tax on (D-114, D-123); invoice layout stays "not verified" (Q15) | Owner |
