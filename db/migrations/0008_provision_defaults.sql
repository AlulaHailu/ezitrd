-- 0008_provision_defaults.sql  (run as ezitrd_migrator)
-- Called by the SIGNUP flow (ezitrd_platform connection) right after inserting the tenant row.
-- Creates: preset roles + permissions, document sequences, base units, default store, walk-in customer,
-- default reminder rules. Returns the admin role id so signup can attach the first user.
-- Permission keys here MUST match packages/shared (see docs/05-security-multitenancy.md).
SET ROLE ezitrd_migrator;

CREATE FUNCTION provision_tenant_defaults(p_tenant uuid) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  all_keys text[] := ARRAY[
    'items.view','items.manage','categories.manage',
    'vendors.view','vendors.manage','customers.view','customers.manage',
    'orders.view','orders.manage','purchases.view','purchases.create','purchases.cancel',
    'stores.view','stores.manage','transfers.view','transfers.create','transfers.receive',
    'stock.view','stock.adjust',
    'sales.view','sales.create','sales.cancel','sales.override_price','sales.override_credit_limit','returns.create',
    'payments.view','payments.record',
    'reports.view','reports.cost_margin','dashboard.view','reminders.manage',
    'users.manage','roles.manage','settings.manage','audit.view','billing.manage'];
  manager_excl text[] := ARRAY['users.manage','roles.manage','settings.manage','billing.manage'];
  storekeeper_keys text[] := ARRAY[
    'items.view','vendors.view','orders.view','orders.manage','purchases.view','purchases.create',
    'stores.view','transfers.view','transfers.create','transfers.receive','stock.view','stock.adjust',
    'returns.create','dashboard.view'];
  sales_keys text[] := ARRAY[
    'items.view','customers.view','customers.manage','sales.view','sales.create','returns.create',
    'payments.view','payments.record','stock.view','dashboard.view'];
  r_admin uuid; r_manager uuid; r_store uuid; r_sales uuid; r_viewer uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM tenant WHERE id = p_tenant) THEN
    RAISE EXCEPTION 'provision_tenant_defaults: unknown tenant %', p_tenant;
  END IF;

  INSERT INTO role (tenant_id, code, name, is_system) VALUES (p_tenant,'admin','Admin',true)       RETURNING id INTO r_admin;
  INSERT INTO role (tenant_id, code, name, is_system) VALUES (p_tenant,'manager','Manager',true)    RETURNING id INTO r_manager;
  INSERT INTO role (tenant_id, code, name, is_system) VALUES (p_tenant,'storekeeper','Storekeeper',true) RETURNING id INTO r_store;
  INSERT INTO role (tenant_id, code, name, is_system) VALUES (p_tenant,'sales','Sales',true)        RETURNING id INTO r_sales;
  INSERT INTO role (tenant_id, code, name, is_system) VALUES (p_tenant,'viewer','Viewer',true)      RETURNING id INTO r_viewer;

  INSERT INTO role_permission (tenant_id, role_id, permission_key)
    SELECT p_tenant, r_admin, k FROM unnest(all_keys) k;
  INSERT INTO role_permission (tenant_id, role_id, permission_key)
    SELECT p_tenant, r_manager, k FROM unnest(all_keys) k WHERE NOT (k = ANY (manager_excl));
  INSERT INTO role_permission (tenant_id, role_id, permission_key)
    SELECT p_tenant, r_store, k FROM unnest(storekeeper_keys) k;
  INSERT INTO role_permission (tenant_id, role_id, permission_key)
    SELECT p_tenant, r_sales, k FROM unnest(sales_keys) k;
  INSERT INTO role_permission (tenant_id, role_id, permission_key)
    SELECT p_tenant, r_viewer, k FROM unnest(all_keys) k
    WHERE (k LIKE '%.view' OR k IN ('reports.view','dashboard.view')) AND k <> 'reports.cost_margin';

  INSERT INTO document_sequence (tenant_id, doc_type, prefix, padding) VALUES
    (p_tenant,'PO','PO',4), (p_tenant,'PUR','PUR',4), (p_tenant,'SAL','SAL',4), (p_tenant,'TRF','TRF',4),
    (p_tenant,'ADJ','ADJ',4), (p_tenant,'PAY','PAY',4), (p_tenant,'PRT','PRT',4), (p_tenant,'SRT','SRT',4),
    (p_tenant,'BAT','B',4);

  INSERT INTO unit_of_measure (tenant_id, code, name) VALUES
    (p_tenant,'pcs','Pieces'), (p_tenant,'kg','Kilogram'), (p_tenant,'m','Metre'),
    (p_tenant,'ltr','Litre'),  (p_tenant,'ctn','Carton'), (p_tenant,'box','Box');

  INSERT INTO store (tenant_id, code, name) VALUES (p_tenant,'MAIN','Main store');

  -- PROPOSED default: a generic customer for cash/one-time sales so a sale never needs a full customer record.
  INSERT INTO customer (tenant_id, customer_type, name) VALUES (p_tenant,'one_time','Walk-in customer');

  INSERT INTO reminder_rule (tenant_id, kind, params) VALUES
    (p_tenant,'cash_collection','{"days_before_due":3}'),
    (p_tenant,'payable_due','{"days_before_due":3}'),
    (p_tenant,'min_stock','{}'),
    (p_tenant,'out_of_stock','{}'),
    (p_tenant,'po_overdue','{}'),
    (p_tenant,'trial_ending','{"days_before":5}');

  RETURN r_admin;
END
$$;

REVOKE ALL ON FUNCTION provision_tenant_defaults(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provision_tenant_defaults(uuid) TO ezitrd_platform;
