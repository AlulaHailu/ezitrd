# Platform console (D-153) — owner's guide

Address: `https://ezitrd.com/admin` (not linked from the landing page). Off until `PLATFORM_JWT_SECRET` and
`PLATFORM_TOTP_KEY` are set (see `deploy.md`).

## First time
1. `pnpm db:migrate` (0023–0026), then `pnpm admin:create --email you@x.com --name "Your name" --role owner`.
2. Open the printed link (works once): choose a password, add the key to your authenticator app, type the 6-digit code,
   **save the 10 recovery codes** (each works once; they are the only way in if the phone is lost).
3. Staff later: Staff → Add (owner only). Roles: **owner** (everything), **support** (businesses, notes, user help; no money,
   no audit log).

## Everyday jobs
| Job | Where |
|---|---|
| A customer paid (bank / mobile money) | Businesses → the business → **Record payment** (reference, plan, period); a paid-first signup: **Signups → Waiting for payment → Record payment** (creates the business and sends the invite) |
| Extend a trial, change plan | the business page (More) |
| Pause / close / reopen | More → needs a reason and the business name typed exactly |
| Customer cannot sign in | Users tab: resend invite, reset email, unlock |
| Prices, VAT, rest day, holidays | Plans, Settings (owner only) |
| Who did what | Audit log (owner only) |

Sign-in is limited to 10 attempts per 15 minutes per IP. Idle for 15 minutes = signed out.
`ADMIN_LOGIN_LIMIT` exists only for the browser tests: never set it on the server.
