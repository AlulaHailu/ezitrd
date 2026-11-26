# Hosting check: AletCloud (beta, B1)

Source: aletcloud.com pages read 2026-11-25 (home, pricing, products/vps, products/databases, products/storage,
products/email, legal/sla, support, about). Facts below are what the site says; "not stated" = ask Alet.

## What they offer (from the site)
- Alet Technology PLC, Addis Ababa. Hardware in Ethio Telecom's Bole data centre; one region (`et-addis-1`), one site.
- SLA 99.5 % monthly (compute, block and object storage; managed databases not named). Support: 6993,
  support@aletcloud.com, Telegram; critical first response within 4 h.
- VPS (SSD, root, Ubuntu/Debian/etc., billed by the minute, monthly cap): Pro 2 vCPU / 4 GB / 30 GB = 4,500 ETB/mo;
  Ultra 4 vCPU / 8 GB / 40 GB = 8,000 ETB/mo. Public IPv4 +300 ETB/mo. Extra disk 100 ETB/GB/mo.
  VPS snapshots + daily backups (1–30 days).
- Managed PostgreSQL 14–18 (16 available); Pro 150 ETB/mo (5 GiB, 25 connections), Ultra 500 ETB/mo (20 GiB, 100
  connections). Backups: daily logical export, no point-in-time restore, same data centre.
- S3-compatible object storage (`s3.aletcloud.com`), 50 GB = 400 ETB/mo. No second region.
- Business email (mailboxes): Starter 499 ETB/mo, 200 sends per mailbox per day, SMTP 587 with login.
- Payment: prepaid ETB wallet (telebirr, bank, card via Chapa), 15 % VAT on top-up. **Services are suspended when
  the wallet runs out.**

## Free tier (checked 2026-11-25: /pricing, /products/app-hosting, /products/databases)
- Free with no time limit: **one Solo app** (0.25 CPU, 256 MiB memory, 100 build minutes, one replica, files lost on
  each deploy) and **one Solo database** (PostgreSQL 14–18, 0.25 CPU, 256 MiB, 1 GiB disk, 10 connections, **no
  backups of any kind**). No free VPS, no trial credit. Sign-up: phone number + one SMS, no card.
- Cheapest paid extras, billed by the minute: Pro app 0.5 ETB/hour (512 MiB); Pro VPS 6.25 ETB/hour.
- What the free tier can test for EziTrd: whether managed PostgreSQL lets us create our 3 roles (BYPASSRLS needs a
  superuser) and whether the API and the migrations run there. One tenant can be reached at
  `<subdomain>.app.aletcloud.com` with `BASE_DOMAIN=app.aletcloud.com`, or at `demo.ezitrd.com` with one DNS record.
- What it cannot test: web + API are two Node processes (only one free app; 256 MiB is too little for both, ESTIMATED),
  self-installed PostgreSQL + Caddy + wildcard subdomains (the planned beta setup needs the VPS), backups.
- **Memory measured 2026-11-25** (full browser suite, one user at a time, Windows working set): API median 97 MB,
  peak 185 MB (API still runs through `tsx`); web median 94 MB, peak 118 MB; **both together peak 273 MB**, already
  over the free app's 256 MiB, so the free app is ruled out. Pro app (512 MiB) fits a small beta with room to spare.
- **Re-measured 2026-11-26 after the backend moved into Next.js (D-127), one process, Node heap capped at 128 MB
  (D-130):** full browser suite passes; working set peak 152 MB, median 138 MB; private bytes peak 169 MB; live heap
  ≈ 50 MB. So the free app (256 MiB) is possible for one user at a time; several users at once is not measured yet
  (B6). Keep the Pro app (512 MiB) as the fallback. Linux figures may differ from Windows.
- The real plan can be tried on a Pro VPS for a few days: about 150 ETB/day + IPv4 (ESTIMATED, before VAT), then deleted.

- **Owner decision 2026-11-26 (D-136): Pro app (512 MiB) + managed DB Pro** for the beta; heap cap raised to 256 MB.

## Domain `ezitrd.com` (registered at AletCloud, 2026-11-25)
From /products/domains and /docs/domains (read 2026-11-25):
- DNS records edited by the customer in the console zone editor (A, AAAA, CNAME, MX, TXT "and the rest"). **Wildcard
  (`*.ezitrd.com`) and CAA: not stated.** No DNS API (only their MCP endpoint).
- Nameservers can be delegated to another provider. Fallback if wildcard is refused: move DNS only (not the
  registration) to Cloudflare's free plan.
- Transfer lock on from registration; EPP code available in the console; auto-renew is paid **from the wallet**
  (empty wallet at renewal = risk of losing the name); WHOIS privacy is a paid add-on; two-factor login not stated.

## Fit for EziTrd
| Need | Verdict |
|---|---|
| PostgreSQL 16 | Yes (managed or self-installed on the VPS) |
| Our 3 database roles (`ezitrd_app` NOBYPASSRLS, `ezitrd_platform` BYPASSRLS, migrator), needs superuser once for `db:bootstrap` | **Not stated for managed PostgreSQL**; managed services usually refuse BYPASSRLS / superuser. Self-installed PostgreSQL on the VPS: yes. |
| One address per business with HTTPS | Our own Caddy on the VPS: certificate per business subdomain issued on demand (Let's Encrypt HTTP check), no wildcard certificate needed. Needs a wildcard DNS record `*.domain` → server IP: **not stated** whether Alet DNS allows it. |
| Backups with point-in-time restore, copy off the server | Self-run: nightly `pg_dump` + WAL archiving to Alet S3 (same data centre). A copy in a **second place** is needed (Alet has one site); outside Ethiopia raises the data-protection question (Q14, legal). |
| Invite / reset emails | Business email Starter is enough for a beta (200/day per mailbox); SPF/DKIM support not stated. |
| Uptime | 99.5 % allows about 3.6 h down per month; single site. Fine for a beta; tell beta users. |

## Recommendation (Claude, ESTIMATED sizes)
For the beta: **one Pro VPS (2 vCPU / 4 GB)** running API + web + **self-installed PostgreSQL 16** + Caddy;
backups to Alet S3 (50 GB) plus a second copy elsewhere; Business Email Starter for sending. Resize to Ultra if the
load check (B6) says so (resize = one reboot).
Rough monthly cost: VPS 4,500 + IPv4 300 + S3 400 + email 499 ≈ **5,700 ETB, ≈ 6,550 ETB with 15 % VAT**
(ESTIMATED; extra disk not included). Set a wallet top-up reminder: an empty wallet suspends the service.

## Questions for Alet (owner or Claude by email, before buying)
1. Does your DNS allow a wildcard record (`*.example.com` → IP)? Is there a DNS API?
2. Is inbound port 80/443 open to a VPS public IP, and may we run our own Let's Encrypt certificates?
3. Is outbound SMTP 587 to your mail server allowed from a VPS? Do mailboxes support SPF and DKIM for our domain?
4. VPS daily backups: retention choice and price? Stored outside the VPS host?
5. Is "4 MBps" megabytes or megabits per second, and is there a monthly transfer limit?
6. Firewall, DDoS protection, IPv6?
7. (Only if we choose managed PostgreSQL) can we create roles with BYPASSRLS / NOBYPASSRLS, and is there a superuser for setup?

## Comparison: Ethio Telecom (checked 2026-11-25)
Source: ethiotelecom.et "Domain name, web hosting and email services" page and the hosting portal
myportal.ethiotelecom.et (cloud server list, gid=35), read with curl (the site's certificate chain fails in some tools).
- **Cloud servers** ("CPU optimized", dedicated compute and storage, SSH, weekly backup = 1 copy overwritten each
  week, 24/7 support by email ETZCloudSupport@ethiotelecom.et), billed **semi-annually, paid in advance**:
  - 1 CPU / 2 GB, **shared public IP through "ETZ Proxy"**, 2 Mbps: ETB 19,205.92 per 6 months. Shared IP: not usable
    for us without checking (our own HTTPS per business subdomain needs ports 80/443 on our own IP).
  - **2 CPU / 4 GB / 30 + 25 GB SSD, dedicated public IP**: 2 Mbps ETB 29,644.74 (≈ 4,940/month);
    4 Mbps ETB 37,576.74 (≈ 6,260/month); 8 Mbps ETB 46,744.74 (≈ 7,790/month), per 6 months.
  - Bigger RAM-optimized plans start at 2 CPU / 16 GB, ETB 60,202.41 per 6 months.
  - Whether VAT is included: not stated. Prices exclude OS / database licences (PostgreSQL is free, so no issue).
- **Older VPS packages** (same page): Silver 2 GB / 30 GB ETB 6,400, Gold 4 GB / 50 GB ETB 10,379, Platinum 8 GB /
  100 GB ETB 15,845; billing period not stated on the page; hosting plans have a **one-year minimum**, paid in advance
  (invoice paid at a CBE branch per the page).
- Portal also lists ETZ-Backup, Cloud Firewall, bare-metal servers (prices not checked).
- Email packages: Bronze ETB 1,300 (20 accounts) … ; sending limits not stated.
- No managed PostgreSQL, no S3-style storage and no hourly billing found.

| | AletCloud Pro + IPv4 | Ethio Telecom CSCPUOPT04/05 |
|---|---|---|
| Server | 2 vCPU / 4 GB / 30 GB SSD | 2 CPU / 4 GB / 55 GB SSD |
| Public IP | +300 ETB/month | included (dedicated) |
| Internet speed | "4 MBps" (unit to confirm) | 2 or 4 Mbps (megabits) |
| Price | ≈ 4,800 ETB/month, billed by the minute, no contract | ≈ 4,940–6,260 ETB/month, 6 months prepaid |
| Backups | daily (1–30 days) + snapshots + S3 storage | weekly, one copy |
| Ordering | self-service, telebirr/card/bank | portal + invoice, support by email |
| Location | Ethio Telecom Bole data centre | Ethio Telecom data centre |

**Recommendation (Claude):** AletCloud for the beta: about the same price, monthly with no prepayment, daily
backups and S3 storage for our own backups, faster to start and resize. It sits in the same Ethio Telecom data
centre. Ethio Telecom stays the fallback; if chosen, take a plan with a **dedicated public IP** and at least 4 Mbps.
DNS for `ezitrd.com` can stay with the company where the domain is registered (wildcard records are standard there),
so the provider's DNS does not matter.
