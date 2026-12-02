# Database migrations

PostgreSQL 16 (15 is the minimum: the reconciliation view uses `security_invoker`).

| File | Run as | What |
|---|---|---|
| `0000_roles_and_extensions.sql` | superuser | 3 DB roles (`ezitrd_migrator`, `ezitrd_app`, `ezitrd_platform`), extensions. **Change the placeholder passwords.** |
| `0001_platform_and_tenancy.sql` | migrator | plan, pending_signup, tenant, settings, subscription, roles/permissions, users, sessions, stores, audit log, notifications, gapless numbering, `resolve_tenant()` |
| `0002_catalog_and_parties.sql` | migrator | UoM, category tree (+ cycle trigger), attribute templates, items, tax rates, price groups, vendors, customers |
| `0003_stock.sql` | migrator | batch, stock_movement (append-only), stock_balance, reconciliation view, transfers, adjustments |
| `0004_trade_documents.sql` | migrator | purchase orders, purchases (+ additional costs), purchase returns, sales, sale-line-batch, sales returns |
| `0005_payments_and_tax.sql` | migrator | payments + allocations, document tax lines |
| `0006_row_level_security.sql` | migrator | ENABLE + FORCE RLS and `tenant_isolation` policy on every table with `tenant_id`; `assert_rls_coverage()` lint |
| `0007_grants.sql` | migrator | least-privilege grants, append-only enforcement, column-level grants on `tenant` |
| `0008_provision_defaults.sql` | migrator | `provision_tenant_defaults(tenant_id)`: roles, permissions, sequences, units, main store, reminder rules |
| `0009_auth_tokens.sql` | migrator | `apply_tenant_rls(table)` helper (gap #4); `app_user.token_version` (JWT `ver`, bumped to revoke access tokens); `auth_token` (hashed reset/invite tokens); app role can no longer change `tenant.allow_negative_stock` (D-35) |
| `0010_session_idle.sql` | migrator | `user_session.last_activity_at` + live-family index for the 15-min idle timeout (D-83) |
| `0011_stock_engine.sql` | migrator | `line_no` on line tables, manual additional-cost split, nullable purchase-return credit, `idempotency_key` (D-92…D-99) |
| `0012_discard_drafts.sql` | migrator | number required only once posted; a number can never change (D-101) |
| `0013_cancel_posted.sql` | migrator | reversal rows may carry the opposite sign of their type; `cancelled_at/by`, `cancel_reason` (required once numbered) on purchase, purchase return, adjustment, sale, sales return (D-106) |
| `0014_selling_and_money.sql` | migrator | return credit applied to sale/purchase (`credited_total`, `applied_total`), sales-return amounts + tax per line, `sales_return_line_batch`, posted sales return needs a sale, payment void columns, purchase line tax (D-111…D-117) |
| `0015_withholding.sql` | migrator | payment method `withholding` (+ base/rate/receipt checks), `tenant.withholding_agent`, `tenant.withholding_goods_threshold`, `customer.withholds_tax` (D-123) |
| `0016_default_tax_rates.sql` | migrator | `platform_tax_default` (VAT 15 %, Withholding 3 %; app read-only), added to the `assert_rls_coverage()` allow-list (D-126) |
| `0017_purchase_return_tax.sql` | migrator | `purchase_return.subtotal/tax_total` (credit = subtotal + tax), `purchase_return_line.tax_rate_id/tax_amount`; backfill as `ezitrd_platform` (D-125) |
| `0018_tenant_files.sql` | migrator | `tenant_file` (uploaded logos in the database, `tenant_id` + RLS; app SELECT/INSERT/DELETE); clears `logo_path` of logos that were only on disk (D-135) |
| `0019_insight.sql` | migrator | Phase 5: `notification.resolved_at/updated_at` (reminder episodes, dedupe unique among open rows only), `notification_read` (read per user), `notification_digest` (one digest per user per day), app DELETE on `idempotency_key` (24 h purge) (D-137, D-138, D-140) |
| `0020_self_signup.sql` | migrator | Self-signup (D-147): `pending_signup` loses `password_hash`, gains phone, language, `plan_code`/`billing_period` (NULL = trial), `email_confirmed_at`, `created_tenant_id`, stricter address rule; `plan.price_yearly` and the starter/business plans |
| `0021_language.sql` | migrator | Amharic UI step 1 (D-149): `app_user.language` (per user) and `tenant.default_language` (new users start with it; from the signup language), both `en`/`am`. Backfill of Amharic signups runs as `ezitrd_platform` (as in 0017). |
| `0022_platform_access_policy.sql` | migrator | No BYPASSRLS (D-150): policy `platform_access` (`TO ezitrd_platform`, all rows) on every tenant table and `tenant`; `apply_tenant_rls()` creates it with `tenant_isolation`; `assert_rls_coverage()` checks both policies, no others, and that `ezitrd_app` is not a member of the platform/migrator roles. The attribute itself is removed by 0000 (`pnpm db:bootstrap`). |
| `0023_tenant_lookups.sql` | migrator | One address for every business (D-152): SECURITY DEFINER lookups (`resolve_tenant_by_id`, `login_tenants`, `session_tenant`, `auth_token_tenant`) that return tenant ids only, closed tenants never |
| `0024_platform_admin.sql` | migrator | Platform admin console step 1 (D-153): `platform_admin` gains role, setup link, authenticator state, lockout; new `platform_session`, `platform_recovery_code`, `platform_audit` (append-only). All platform-only (no `tenant_id`; the audit column is `target_tenant_id`), no privilege for `ezitrd_app`, allow-listed in `assert_rls_coverage()` |
| `0025_platform_billing.sql` | migrator | Platform admin console step 2 (D-153): `subscription_payment` gains net / VAT / total, period, reference, `recorded_by`, void columns (no DELETE for the platform role); new platform-only `platform_setting` (one row: VAT registration, rate 15 % seeded, threshold, rest day, grace days) and `platform_holiday`; `tenant.grace_ends_at`; backfills payment rows from past `tenant.activate` audit entries; `assert_rls_coverage()` allow-list |
| `0026_platform_notes.sql` | migrator | Platform admin console step 4 (D-153): platform-only `tenant_note` (business, text, follow-up date, done); `assert_rls_coverage()` allow-list |
| `../seed/reserved_subdomains.sql` | platform | subdomains tenants cannot claim |
| `../tests/rls_smoke.sql` | superuser | database-level isolation smoke test (fresh DB only) |

## How to run (Phase 1 runner)
Do not run these files by hand with psql any more. Use the runner in `packages/db/src/migrate.ts`:

- `pnpm db:bootstrap` — as the superuser: creates `PG_DATABASE` if missing, runs `0000`, sets the three role passwords from `.env` (the placeholders in `0000` are never used), creates the `ezitrd_meta` schema.
- `pnpm db:migrate` — as `ezitrd_migrator`: applies every not-yet-applied file in filename order, **each in one transaction**, re-runs the seeds, then `SELECT assert_rls_coverage();`.
- `pnpm db:lint` — `assert_rls_coverage()` only.

Bookkeeping is `ezitrd_meta.schema_migrations (filename, checksum)`. It lives outside `public` on purpose: `0007` grants the app role rights on all tables in `public`, so a bookkeeping table there would be writable by the app. The checksum is SHA-256 of the file with line endings normalised (same on Windows and Linux). **If an applied file is edited, `db:migrate` stops with an error.**

## Rules
- Forward-only. Never edit an applied migration; add a new one.
- Run each file in a single transaction (`psql --single-transaction`, or your runner's default). `0000` is the exception because roles/extensions are cluster-level.
- Every new tenant table: `tenant_id uuid NOT NULL REFERENCES tenant(id)`, `PRIMARY KEY (tenant_id, id)`, composite FKs `(tenant_id, x_id)`, then `SELECT apply_tenant_rls('public.<table>');` (from 0009; since 0022 it adds both `tenant_isolation` and `platform_access`), then explicit GRANTs. The runner runs `assert_rls_coverage()` after every migration and fails if a table was missed.
- No default privileges on purpose: a forgotten GRANT fails loudly.
- Money `numeric(18,2)`, quantity `numeric(18,3)`, unit cost `numeric(18,4)`. No floats.

## Verified
When this package was built, 0000–0008 were applied in order to an empty PostgreSQL 16.15 database and `db/tests/rls_smoke.sql` passed all checks: no tenant context → zero rows; tenant A cannot read/update/delete/insert into tenant B; composite FK blocks cross-tenant references; stock ledger and audit log are immutable (privilege + trigger); negative stock rejected; numbering gapless across rollback; pre-login tenant resolution works. That is a database-level proof only.

Phase 1 (2026-11-23): 0000–0009 are applied by the runner in every test run (local PG18) and in CI (PG16), and the smoke test's checks now live in the automated Vitest suites (`pnpm test`, `pnpm test:tenancy`), plus API-level cross-tenant tests. Still not done: load testing, backup/restore test, any test through a connection pooler (PgBouncer).

0012 (Phase 3, session 7): discarded drafts are `cancelled` without a number; "number required" only once posted; trigger `keep_doc_number()` blocks changing a number once given (D-101).

0011 (Phase 3, session 6): `line_no` on line tables, `purchase_additional_cost_line`, nullable purchase-return credit, `idempotency_key`. The stock-engine tests (`packages/stock-engine/test`) run on every test database.

## Known gaps (honest list)
1. ~~Idempotency table missing.~~ **Done in 0011:** `idempotency_key` (D-95). The API middleware comes with the Phase 3 routes.
2. Posted-document immutability is enforced in application code only. Consider triggers that reject UPDATE of core fields when `status = 'posted'`.
3. `tenant.allow_negative_stock` is a reserved column; the CHECK on `stock_balance.qty_on_hand >= 0` makes negative stock impossible at the database level.
4. ~~RLS policy creation for future tables relies on the loop in `0006`.~~ **Done in 0009:** `apply_tenant_rls(table)`.
5. ~~Walk-in customer and Main store defaults were PROPOSED.~~ **DECIDED** 2026-11-23 (D-80, Q16).
6. No search indexes (trigram) yet; add when the item/customer lists need fuzzy search.
7. `plan` pricing and limits are empty on purpose. Not decided.
