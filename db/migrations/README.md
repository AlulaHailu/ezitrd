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
| `../seed/reserved_subdomains.sql` | platform | subdomains tenants cannot claim |
| `../tests/rls_smoke.sql` | superuser | database-level isolation smoke test (fresh DB only) |

## Rules
- Forward-only. Never edit an applied migration; add a new one.
- Run each file in a single transaction (`psql --single-transaction`, or your runner's default). `0000` is the exception because roles/extensions are cluster-level.
- Every new tenant table: `tenant_id uuid NOT NULL REFERENCES tenant(id)`, `PRIMARY KEY (tenant_id, id)`, composite FKs `(tenant_id, x_id)`, explicit GRANTs, then `SELECT assert_rls_coverage();` must pass. RLS policies are applied by re-running the loop in `0006` as part of the new migration (copy it) or by calling a helper you add.
- No default privileges on purpose: a forgotten GRANT fails loudly.
- Money `numeric(18,2)`, quantity `numeric(18,3)`, unit cost `numeric(18,4)`. No floats.

## Verified
When this package was built, 0000–0008 were applied in order to an empty PostgreSQL 16.15 database and `db/tests/rls_smoke.sql` passed all checks: no tenant context → zero rows; tenant A cannot read/update/delete/insert into tenant B; composite FK blocks cross-tenant references; stock ledger and audit log are immutable (privilege + trigger); negative stock rejected; numbering gapless across rollback; pre-login tenant resolution works. That is a database-level proof only. No application code exists yet, and there is no load testing, no backup/restore test, and no test through a connection pooler. Phase 1 turns the smoke test into a proper automated suite.

## Known gaps to address in Phase 1 (honest list)
1. Idempotency: there is no table for `Idempotency-Key` handling on POST endpoints (retries could double-post). Add it in the Phase 3 migration.
2. Posted-document immutability is enforced in application code only. Consider triggers that reject UPDATE of core fields when `status = 'posted'`.
3. `tenant.allow_negative_stock` is a reserved column; the CHECK on `stock_balance.qty_on_hand >= 0` makes negative stock impossible at the database level.
4. RLS policy creation for future tables relies on the loop in `0006`; wrap it as a reusable function when the first post-0008 migration is written.
5. `provision_tenant_defaults` seeds a "Walk-in customer" and a "Main store". These are PROPOSED defaults, not decisions.
6. No search indexes (trigram) yet; add when the item/customer lists need fuzzy search.
7. `plan` pricing and limits are empty on purpose. Not decided.
