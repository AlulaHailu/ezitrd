-- 0007_grants.sql  (run as ezitrd_migrator)
-- Least privilege. RLS protects rows; grants protect tables, columns and history.
-- RULE: any future migration that adds a table must add its own GRANT lines here-style. There are NO default
-- privileges on purpose: a forgotten table fails loudly (permission denied) instead of being silently open.
SET ROLE ezitrd_migrator;

-- ---------------------------------------------------------------------------
-- ezitrd_app: the API's tenant-request role
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO ezitrd_app;

-- platform-only tables: no access at all
REVOKE ALL ON platform_admin, signup_attempt, pending_signup FROM ezitrd_app;
-- reference tables: read-only
REVOKE INSERT, UPDATE ON plan, reserved_subdomain FROM ezitrd_app;
-- billing history: tenant Admin may read, only platform writes
REVOKE INSERT, UPDATE ON subscription, subscription_payment FROM ezitrd_app;
-- tenant row: no creation by the app; update only the tenant-editable columns
REVOKE INSERT, UPDATE ON tenant FROM ezitrd_app;
GRANT UPDATE (company_name, logo_path, brand_color, calendar_pref, timezone,
              tax_enabled, allow_negative_stock, block_over_credit_limit,
              backdate_window_days, period_locked_until) ON tenant TO ezitrd_app;
-- views are read-only
REVOKE INSERT, UPDATE ON v_stock_balance_mismatch FROM ezitrd_app;

-- append-only history: even the app (and platform) cannot update or delete
REVOKE UPDATE, DELETE ON batch, stock_movement, audit_log FROM ezitrd_app;

-- DELETE is granted only where a hard delete is legitimate: config rows and DRAFT document lines.
-- Posted documents are never deleted (cancel/reverse instead). Application code must still refuse to
-- delete lines of a posted document.
GRANT DELETE ON
  item_attribute_value, item_uom_conversion, item_store_reorder, customer_group_price,
  user_store_access, role_permission, user_session, notification, reminder_rule, tenant_setting,
  attribute_definition, tax_rate,
  purchase_order_line, purchase_line, purchase_additional_cost, purchase_return_line,
  sale_line, sale_line_batch, sales_return_line,
  transfer_line, transfer_line_batch, adjustment_line,
  payment_allocation
TO ezitrd_app;

-- ---------------------------------------------------------------------------
-- ezitrd_platform: cross-tenant jobs, signup, console. BYPASSRLS, so keep its use narrow.
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ezitrd_platform;
REVOKE UPDATE, DELETE ON batch, stock_movement, audit_log FROM ezitrd_platform;
REVOKE INSERT, UPDATE, DELETE ON v_stock_balance_mismatch FROM ezitrd_platform;
GRANT EXECUTE ON FUNCTION assert_rls_coverage() TO ezitrd_platform;
