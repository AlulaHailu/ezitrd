# Deploy and run (B2, B5)

One Next.js process serves screens and API (D-127). PostgreSQL 16. Status: **written, not yet tried on a server.**
Two targets; the owner chose A on the **Pro app** (512 MiB, D-136, 2026-11-26). B stays the fallback if A cannot meet a blocker below.

## Blockers to clear before the first beta business
1. ~~**Database roles on Alet managed PostgreSQL.**~~ **Cleared 2026-12-01 (D-150), proven on Alet:** bootstrap, all migrations, tenant isolation and a backup ran as Alet's admin login; the backup restored locally. Tested 2026-12-01 on a free Solo instance: the admin login has
   CREATEROLE but no BYPASSRLS and cannot create databases, so the old `ezitrd_platform` (BYPASSRLS) was refused.
   **Fixed by D-150:** no role needs BYPASSRLS any more (policy `platform_access`, migration 0022), and
   `db:bootstrap` uses the existing database. On Alet set `PG_SUPERUSER` / `PG_SUPERUSER_PASSWORD` to the admin
   login Alet shows, `PG_DATABASE` to its database name. Backups run as `ezitrd_migrator`. Note: Alet's password may
   contain `:` or `@`; we build connections from parts, so put it in `.env` as is (never in a URL unencoded).
2. ~~**Uploaded logos.**~~ **Done (D-135, 2026-11-26):** logos are stored in the database (table `tenant_file`),
   so a deploy that wipes the app's files loses nothing, and the database backup covers them.
3. ~~**Subdomains.**~~ **Gone (D-152, 2026-12-02):** Alet serves only hostnames attached to the app, so every
   business is now on one address, `https://ezitrd.com`; the sign-in (email + password) finds the business. One
   ordinary custom domain (+ `www` if wanted), no wildcard DNS or certificate.
4. **Email** (B4): a sending account (owner), DNS records, then the SMTP settings below; steps and the check in
   `docs/ops/email.md` (`pnpm mail:check`).

## Environment (both targets)
Put these in the host's secret settings (A) or `/srv/ezitrd/.env`, mode 600 (B). Never in git.
| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `PGHOST`, `PGPORT`, `PG_DATABASE` | the database |
| `PGSSLMODE` | `require` if the database is reached over a network (managed DB). `require` also checks the server certificate; if Alet's certificate cannot be checked, `no-verify` (encrypted, not verified) is the fallback: note it as a known gap |
| `EZITRD_APP_PASSWORD`, `EZITRD_PLATFORM_PASSWORD`, `EZITRD_MIGRATOR_PASSWORD` | long random strings (different from dev) |
| `PG_SUPERUSER`, `PG_SUPERUSER_PASSWORD` | only where `db:bootstrap` / `db:restore-drill` run (on Alet: the admin login Alet gives, D-150); not needed by the app process |
| `JWT_SECRET` | 64 random characters (`openssl rand -base64 48`) |
| `PUBLIC_WEB_URL` | `https://ezitrd.com` (D-152: the one address; used in email links, no trailing slash) |
| `TRUSTED_PROXY_HOPS` | number of proxies in front that append to `X-Forwarded-For` (B: 1 for Caddy; A: ask Alet, D-129) |
| `MAIL_TRANSPORT=smtp`, `SMTP_HOST`, `SMTP_PORT=587`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`, `MAIL_REPLY_TO` | sending service (`docs/ops/email.md`). With a user set, TLS is required before the password is sent (D-134). Port 465: add `SMTP_SECURE=true`. `MAIL_REPLY_TO=support@ezitrd.com` (D-148). |
| `OPS_ALERT_EMAIL`, `OPS_DB_LIMIT_MB`, `BACKUP_DIR` | monitoring (below) |
| `PLATFORM_JWT_SECRET`, `PLATFORM_TOTP_KEY` | platform admin console at `/admin` (D-153): two different random secrets of 48+ characters (`openssl rand -base64 48`), neither equal to `JWT_SECRET`. Unset = console off. Keep `PLATFORM_TOTP_KEY` safe: lose it and every staff member sets up their authenticator again. Then `pnpm admin:create --email … --name … --role owner` and open the printed link. Run `pnpm db:migrate` first (0023, 0024). |
| Object storage (5 GB, D-136) | bucket + access key for backup copies; used by the backup job's copy step (rclone), not by the app |
| `PORT` | where Next.js listens (default 3000) |

## Build and start
```
corepack enable
pnpm install --frozen-lockfile
pnpm --filter @ezitrd/web build
pnpm --filter @ezitrd/web start        # node --max-old-space-size=256 … next start (D-130/D-136), port from PORT
```
First time only, on a machine that can reach the database as superuser: `pnpm db:bootstrap`. Every release:
`pnpm db:migrate` (as migrator; one transaction per file, then `assert_rls_coverage()`) **before** starting the new
version. Create a business by hand: `pnpm tenant:create --company "X PLC" --admin-email a@b.c` (`--subdomain` optional: only
the internal workspace code, D-152; left out, it is made from the company name).

**Production settings check (D-145).** With `NODE_ENV=production` the server refuses to start, and prints every
missing setting, when: `PUBLIC_WEB_URL` is localhost or not `https://`; `MAIL_TRANSPORT` is not `smtp`; `SMTP_HOST` is local; `SMTP_USER`/`SMTP_PASSWORD` are empty; `MAIL_FROM` is a
`.local` address; `COOKIE_SECURE=false`; `JWT_SECRET` is shorter than 48 characters. Check the first start's log.
`ALLOW_LOCAL_SETTINGS=true` (browser tests, local load check) is refused on any real domain.

**Amharic (D-149).** `AMHARIC_UI=on` (default since 2026-12-01, owner) shows the EN / አማ switch; `off` hides it.

**Commands run from the owner's PC against the live database** (`db:migrate`, `tenant:create`, `ops:check`) must
use the production settings, not the dev `.env`: keep them in a separate file (e.g. `C:\ezitrd-prod\.env`, never in
the repo) and set them in the PowerShell window first, including `$env:NODE_ENV='production'`, so the same check
applies. Otherwise `tenant:create` sends the invite through the local Mailpit with a localhost link. After
`tenant:create`, check its output: `sent via` must be the sending service, `link to` must be
`https://ezitrd.com`.

**Security headers (D-145).** Production builds send `Content-Security-Policy` (everything from this site only,
never framed) and `Strict-Transport-Security` (one year, subdomains). Serve the app **only over HTTPS** from the
first day: after one visit a browser refuses plain http for that address for a year.

### A: Alet app platform (Pro app 512 MiB + managed DB Pro, D-136)
- Build command `corepack enable && pnpm install --frozen-lockfile && pnpm --filter @ezitrd/web build`; start
  command `pnpm --filter @ezitrd/web start`; Node 24; health check path `/health`.
- Migrations and `tenant:create` run from the owner's PC (or a one-off job) against the managed DB with
  `PGSSLMODE=require`, before the new version starts.
- Learned on the 2026-12-03 deploy: (1) **every settings change in the Alet dashboard restarts the running
  version at once** with the new settings. A setting the old version needs (here `PUBLIC_WEB_URL_TEMPLATE`) can
  make that restart fail; Alet then keeps the previous copy serving, so the site stayed up. (2) The database's
  **public port changes each time public access is switched on**: read it again (Alet dashboard or
  `listDatabases`) and update `PGPORT` in `C:\ezitrd-prod\.env`. (3) Copy production secrets only from
  `C:\ezitrd-prod\.env`, never from the repo's dev `.env`. (4) A build took about 45 minutes that day.
- Memory: heap cap 256 MB in a 512 MiB app (D-136). Measured under the old 128 MB cap: 152 MB peak for one user at a
  time (Windows, D-130); several users not measured yet (B6). Whether the Pro app also loses files on deploy is not
  stated; it no longer matters: the app keeps no files (logos in the database, D-135).

### B: one VPS (Ubuntu 24.04, 2 vCPU / 4 GB)
1. `apt install postgresql-16 caddy`; Node 24 from nodesource; user `ezitrd`; checkout in `/srv/ezitrd`.
2. PostgreSQL listens on localhost only. `pnpm db:bootstrap`, `pnpm db:migrate`.
3. systemd unit `/etc/systemd/system/ezitrd.service` (restarts on crash and after reboot):
   ```
   [Unit]
   Description=EziTrd
   After=network.target postgresql.service
   [Service]
   User=ezitrd
   WorkingDirectory=/srv/ezitrd
   EnvironmentFile=/srv/ezitrd/.env
   ExecStart=/usr/bin/pnpm --filter @ezitrd/web start
   Restart=always
   RestartSec=5
   [Install]
   WantedBy=multi-user.target
   ```
   `systemctl enable --now ezitrd`. Logs: `journalctl -u ezitrd` (JSON lines, `tenant_id` on each, no bodies or cookies).
4. Caddy (`/etc/caddy/Caddyfile`), one address (D-152):
   ```
   ezitrd.com {
       reverse_proxy 127.0.0.1:3000
   }
   www.ezitrd.com {
       redir https://ezitrd.com{uri} permanent
   }
   ```
   Caddy appends the client IP to `X-Forwarded-For`, so `TRUSTED_PROXY_HOPS=1`.
5. DNS: `A ezitrd.com` (and `www`) → the server IP. Firewall: only 22, 80, 443 open.
   `ezitrd.com` serves the landing site, signup and every business's app (D-147, D-152). Set `OPS_ALERT_EMAIL`: paid signups waiting for payment are sent there with the `pnpm billing:activate` command to run.
6. Release: `git pull && pnpm install --frozen-lockfile && pnpm db:migrate && pnpm --filter @ezitrd/web build &&
   systemctl restart ezitrd` (a few seconds down; tell beta users the release window).

## Scheduled jobs (Phase 5, D-140)
The web server itself runs reminders, the daily email digest (from 07:00 Addis Ababa time) and the 24 h Idempotency-Key purge every `JOBS_INTERVAL_MINUTES` (default 10). Nothing to install. Check the log for `scheduled jobs done` (and `scheduled job step failed` with a tenant id). If the platform ever runs more than one copy of the app, that is safe (per-tenant lock). To run the jobs from an outside scheduler instead, set `JOBS_INTERVAL_MINUTES=0` there and call `pnpm jobs:run`. Email (B4) must work for the digest.

## Monitoring (B5)
| What | How |
|---|---|
| Up | An outside uptime monitor (any free one) calls `https://ezitrd.com/health/db` every 5 min: 200 = app and database answer; 503 or no answer = alert to the owner's phone/email. `/health` alone checks only the app. |
| Errors | Every unexpected error is logged as `"unhandled error"` (level 50) with the tenant id; failed emails as `after-commit task failed`. B: `journalctl -u ezitrd -p err` or `journalctl -u ezitrd | grep '"level":50'`. A: the platform's log view. |
| Disk, database size, connections, stock ledger, backup age | `pnpm ops:check --alert` hourly (cron on B; on A from the backup machine). Warns at 80 % of `OPS_DB_LIMIT_MB` (Alet DB Pro = 5120), 80 % of max connections, < 15 % free disk, any `v_stock_balance_mismatch` row, newest backup older than 26 h. Emails `OPS_ALERT_EMAIL` when anything warns. Thresholds ESTIMATED. |
