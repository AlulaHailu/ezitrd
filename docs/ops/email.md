# Email for the beta (B4)

EziTrd sends five kinds of email: signup confirmation (landing page), invites, password resets, the daily
reminder digest (one per user per day, D-138) and ops alerts to the owner. Every one is plain text, sent over
SMTP from `MAIL_FROM` (e.g. `EziTrd <no-reply@ezitrd.com>`).

**Built (Claude, D-134 + D-148):** SMTP login with TLS required, timeouts so a stuck mail server cannot hold a
request, optional `MAIL_REPLY_TO`, and `pnpm mail:check` (settings, DNS records, SMTP login, test emails).
**Not built:** bounce handling (a refused address shows in the server log as `after-commit task failed`;
bounces that come back later go to the sending service's dashboard), HTML emails.

## 0. What is set up (2026-12-01)

- **Service: Brevo free** (owner's account). Domain `ezitrd.com` **authenticated** (no branded subdomain: our
  emails are plain text and `*.ezitrd.com` is for tenants). Sender `EziTrd <no-reply@ezitrd.com>` verified.
  The older sender `Ezi Trade <owner's Gmail>` is still in the account; do not use it (a Gmail From fails DMARC).
- **DNS at AletCloud** (added by Claude through the AletCloud tools; AletCloud refuses TTL below 7200):
  TXT `@` `brevo-code:…`, CNAME `brevo1._domainkey` → `b1.ezitrd-com.dkim.brevo.com`, CNAME `brevo2._domainkey`
  → `b2.ezitrd-com.dkim.brevo.com`, TXT `_dmarc` `v=DMARC1; p=none; rua=mailto:rua@dmarc.brevo.com` (DMARC
  reports go to Brevo's dashboard). **No SPF record**: Brevo did not ask for one; DMARC passes through DKIM. When a
  mailbox host for `support@` is added, give it the one SPF record (and MX).
- **SMTP:** `smtp-relay.brevo.com:587`, login `c613a1001@smtp-brevo.com`, SMTP key named `EZITRD` (owner keeps
  it; it is in the owner's `.env` on a line `EZITRD=`, which the app does not read, so dev mail still goes to
  Mailpit). On the server, put the key in `SMTP_PASSWORD`.
- **First test (2026-12-01):** `mail:check` from the owner's PC on a phone hotspot: login OK, test email accepted,
  Brevo log "Delivered" to Gmail. Inbox/Spam and SPF/DKIM/DMARC in "Show original": owner to look (table in §4).
  On the hotspot, TLS sometimes took > 10 s (the D-148 timeout) and the hotspot's DNS timed out on TXT lookups;
  the same records answer correctly through Google/Cloudflare DNS-over-HTTPS. Re-run `mail:check` on the server.

## 1. Choose a sending service (owner: account, money)

Volume estimate for the beta: the digest is the biggest part, at most one per user per day. With 5 businesses × 5 users,
that is ≈ 25 a day plus a few invites and resets. **ESTIMATED.** All options below are large enough.

| Service | Cost (from their site, 2026-11-30, check before buying) | Daily limit | Notes |
|---|---|---|---|
| **Brevo** free plan | free | 300 / day | SMTP relay, domain authentication (SPF, DKIM, DMARC) on the free plan. Shared sending IPs. |
| Zoho ZeptoMail | pay as you go: 10,000 free to start, then ≈ US$2.50 per 10,000 (credits last 6 months) | none stated | Transactional only (no marketing), which helps deliverability. Needs a foreign card. |
| Resend free plan | free | 100 / day, 3,000 / month | SMTP on the free plan. Too small once there are more than ≈ 80 users (digest). |
| AletCloud Business Email Starter | 499 ETB / month (paid in birr) | 200 sends per mailbox per day | A mailbox, not a sending service. Whether it supports SPF and DKIM for our domain is **not stated**: ask Alet (question 3 in `docs/reports/hosting-aletcloud.md`). |

**Claude's recommendation:** Brevo free for sending. If its signup or sending from Ethiopia gives trouble, use
ZeptoMail. Take **separate mailboxes for receiving** `support@` and `sales@` (the landing page shows them):
AletCloud Business Email or any mail host. Then point `MAIL_REPLY_TO` at `support@ezitrd.com`, so replies to an
invite reach a person. Sources: brevo.com/free-smtp-server, zoho.com/zeptomail/pricing.html, resend.com/pricing,
aletcloud.com (hosting report).

## 2. DNS records on ezitrd.com (owner adds them at AletCloud, or Cloudflare if DNS moves there)

The sending service shows the exact values on its "domains / senders" page after you add `ezitrd.com`. **Copy
them exactly; do not use the examples below.**

| Record | Name | Value (example) | Why |
|---|---|---|---|
| TXT (SPF) | `@` (ezitrd.com) | `v=spf1 include:<the service's spf host> ~all` | lists who may send as ezitrd.com. **Only one SPF record per domain**: if the mailbox host also sends, put both `include:` in the same record. |
| TXT or CNAME (DKIM) | `<selector>._domainkey` | the key the service shows | the service signs every email; receivers check the signature |
| TXT (DMARC) | `_dmarc` | `v=DMARC1; p=none; rua=mailto:support@ezitrd.com` | tells receivers what to do when SPF/DKIM fail, and sends reports. Start at `p=none`; after 2–4 weeks of clean reports change to `p=quarantine`. |
| MX | `@` | the mailbox host's servers | so `support@` / `sales@` and bounces can arrive |
| TXT (verification) | as the service says | as the service says | proves you own the domain |

DNS changes take minutes to a few hours to show.

## 3. Settings on the server

```
MAIL_TRANSPORT=smtp
SMTP_HOST=<the service's SMTP host>
SMTP_PORT=587                      # STARTTLS (465 + SMTP_SECURE=true also works)
SMTP_USER=<SMTP login from the service>
SMTP_PASSWORD=<SMTP key from the service>   # a key made for EziTrd only, never the account password
MAIL_FROM="EziTrd <no-reply@ezitrd.com>"    # the address the service has verified
MAIL_REPLY_TO=support@ezitrd.com
```

The production server refuses to start without the SMTP login or with a `.local` sender (D-145).

## 4. Check (Claude runs this, owner reads the inboxes)

```
pnpm mail:check --dkim-selector <selector> --to <owner's Gmail> --to <an @ethionet.et address> --to <a Yahoo or Outlook address>
```

It prints the settings, checks SPF / DKIM / DMARC / MX for the `MAIL_FROM` domain, logs in to the SMTP server
and sends one test email to each `--to`. Exit code 0 and `RESULT: OK` when nothing needs attention.
"Accepted" only means the sending service took the email. Then, for each test email:
1. Did it arrive in the **Inbox** (not Spam, not Promotions)?
2. Gmail: ⋮ → **Show original**: `SPF: PASS`, `DKIM: PASS`, `DMARC: PASS`. Outlook/Yahoo: "view source" and look
   for `spf=pass dkim=pass dmarc=pass`.
3. Do the same with one real invite (Users → Invite) and one password reset, because the links matter too.

Record the result here:

| Date | To (provider) | Inbox / Spam | SPF | DKIM | DMARC | Notes |
|---|---|---|---|---|---|---|
| 2026-12-03 | Gmail | Inbox | (to check) | (to check) | (to check) | `pnpm mail:check` with the live settings. Check found: no SPF record, no MX record, `MAIL_REPLY_TO` empty; DKIM `brevo1`/`brevo2` ok, DMARC p=none |

**2026-12-03, receiving mail:** support@ezitrd.com (and every other address, ImprovMX `*` alias) is forwarded to the
owner's Gmail by **ImprovMX free** (owner's account). AletCloud DNS: MX `mx1.improvmx.com` (10), `mx2.improvmx.com`
(20); the one SPF line is `v=spf1 include:spf.brevo.com include:spf.improvmx.com ~all`. ImprovMX shows
"Forwarding" (green). `MAIL_REPLY_TO=support@ezitrd.com` set on Alet and in `C:\ezitrd-prod\.env` (2026-12-03), so
a customer's "Reply" reaches support@ -> Gmail. sales@ezitrd.com works the same way (`*` alias). Tested 2026-12-03: forwarded mail arrived but in Gmail **Spam**
(forwarded + new domain); fix on the owner's side = Gmail filter "To: support@ezitrd.com OR sales@ezitrd.com ->
Never send it to Spam". Testing from the owner's Gmail itself shows nothing in the Inbox (Gmail hides a forwarded
copy of a message it already has in Sent): test from another address. Replying as
support@ from Gmail works (2026-12-03): own Brevo **SMTP** key named "Gmail" (`xsmtpsib-…`; an API key `xkeysib-…`
gives "Authentication error"), Gmail "Send mail as" via `smtp-relay.brevo.com:587` TLS, "Reply from the same address
the message was sent to". Gmail replies count toward Brevo's free 300 emails/day together with the app's mail.
| | ethionet.et | | | | | |
| | Yahoo / Outlook | | | | | |

## 5. If emails land in Spam
- `pnpm mail:check` first: a missing DKIM key or a second SPF record are the usual causes.
- `MAIL_FROM` must be on `ezitrd.com` (the domain with the DKIM key), not on the service's own domain.
- New domains have no reputation yet: start with a few emails a day and ask the first users to mark the
  email "Not spam".
- Ethiopian providers: if ethionet.et refuses or delays mail while Gmail is fine, write down the error from the
  service's log and ask the service's support. Do not guess at fixes.
