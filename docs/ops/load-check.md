# Load check (B6)

These are measured numbers, not promises. Each run records the machine, the data and the date. **The beta server still needs its own run** (Linux, Alet Pro app 512 MiB + managed DB, network latency in between). Until then, the numbers below come from the owner's PC only.

## How to run
1. Seed a throwaway database with realistic data (LOCAL only: needs the PG superuser):
   `pnpm exec tsx scripts/load-seed.ts [--tenants 2] [--items 500] [--customers 50] [--sales 300]`.
   It prints the database name and the load-check command.
2. Start a **production** server on that database (the browser suite's build works: `pnpm test:e2e` makes `apps/web/.next-e2e`):
   PowerShell: `$env:NEXT_DIST_DIR='.next-e2e'; $env:PORT='3200'; $env:PG_DATABASE='<name>'; $env:MAIL_TRANSPORT='console'; pnpm --filter @ezitrd/web run start`
3. `node scripts/load-check.mjs --url http://127.0.0.1:3200 --tenants load1,load2 --email owner@example.com --password 'load-check password 1' [--users 5] [--seconds 60] [--think-ms 1000] [--write]`
4. Sample the server's memory meanwhile (Windows: `Get-Process -Id <pid>` once a second; Linux: `ps -o rss= -p <pid>`).
5. Drop the database: `pnpm exec tsx e2e/support/db.ts drop <name>`.

On the server: create 1–2 tenants made for the test (`pnpm tenant:create`), never a real business, because `--write` posts sales.

## Run 1 — owner's PC, 2026-11-26 (session 22)
**Machine:** Windows 11, local PostgreSQL 18 on the same PC, so no network latency (the server will be slower). Production build (`next start`, heap cap 256 MB, D-136). Rate limits on. No proxy (client IP unknown, so all sign-ins share one 10-per-minute bucket).
**Data:** 2 tenants. Each has 500 items in 20 categories, 2 stores, 100 units of every item in both stores (opening stock), 51 customers and 300 posted cash sales of 3 lines each.

Times are in ms, measured by the client, for the whole request (HTTP + transaction + JSON).

| Run | Users | Think | Writes | Requests | Errors |
|---|---|---|---|---|---|
| a | 2 × 5 | 1 s | no | 730 in 64 s (11/s) | none |
| b | 2 × 5 | 1 s | cash sale every 5th round | 1,156 in 95 s (12/s) | none |
| c | 2 × 10 | 0.3 s | cash sale every 5th round | 8,855 in 152 s (58/s) | 4 × sale post 409 (expected, below) |

Median / p95 per request:

| Request | a | b | c |
|---|---|---|---|
| item list (50) | 26 / 54 | 22 / 37 | 24 / 59 |
| stock on hand (50) | 45 / 101 | 40 / 62 | 43 / 81 |
| sales list (50) | 45 / 101 | 40 / 62 | 48 / 90 |
| receivables (aging) | 31 / 74 | 24 / 42 | 31 / 70 |
| one item | 40 / 89 | 31 / 52 | 39 / 86 |
| /api/me | 21 / 53 | 14 / 31 | 19 / 50 |
| sale draft | – | 46 / 84 | 57 / 119 |
| sale post (FIFO, stock lock) | – | 60 / 127 | 69 / 151 |
| sign in (Argon2 19 MiB) | 85 / 322 | 87 / 285 | 74 / 210 |

Slowest single request across all runs: 257 ms (sales list, run a).

**The 4 errors in run c are correct refusals.** Every simulated user sells the *first* item that has stock, so all 20 users sold the same item until it ran out. In the last second, 2 users per tenant tried to sell a unit that another user had just taken, and posting answered 409 (not enough stock). Afterwards the database showed those items at exactly 0 on hand, not negative, and the refused sales were still drafts. So this run also tested the negative-stock block and the stock lock under concurrent selling. No sale posted twice and no balance went below zero.

**Memory (server process, Windows, sampled every second for ≈ 6 minutes):** 100 MB at start; median working set 195 MB; **peak 232 MB working set, 265 MB private bytes.** It grew during run c and did not fall back during the sampling (Node keeps heap it has used, up to the 256 MB cap). In the 512 MiB Pro app (D-136) that leaves ≈ 250 MB of headroom. **ESTIMATED** for Linux: RSS there is usually close to the Windows working set, but this needs measuring on the server.

### What this says, and what it does not
- For 2 businesses with 5–10 people each, all active at once, the app answers in well under a quarter of a second on this PC, and stock posting stays correct under contention.
- It does not say how the beta server behaves: the managed database is reached over a network (each query pays a round trip), and the Pro app's CPU share is unknown. **Run the same three runs on the server before the first business goes live** and add them below.
- 58 requests per second is far above what 20 real people produce (a person makes about one request every few seconds). Run c is a stress run, not a normal day.
