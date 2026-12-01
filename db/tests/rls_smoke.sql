-- db/tests/rls_smoke.sql
-- Smoke test for tenant isolation and ledger rules. Run on a freshly migrated, EMPTY database as a superuser:
--   psql -d ezitrd_test -v ON_ERROR_STOP=1 -f db/tests/rls_smoke.sql
-- It prints PASS lines and aborts with an error on the first failure. This is NOT a replacement for the
-- Phase 1 automated cross-tenant test suite (which must also cover the API, files, search and background jobs);
-- it is the minimum proof that the database layer itself does what the design claims.

\set ON_ERROR_STOP on
\echo '--- setup (as ezitrd_platform, all tenants via platform_access (D-150)) ---'
SET ROLE ezitrd_platform;

INSERT INTO tenant (id, subdomain, company_name) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001','alpha','Alpha Trading PLC'),
  ('bbbbbbbb-0000-0000-0000-000000000002','beta','Beta Wholesale PLC');
SELECT provision_tenant_defaults('aaaaaaaa-0000-0000-0000-000000000001') AS alpha_admin_role \gset
SELECT provision_tenant_defaults('bbbbbbbb-0000-0000-0000-000000000002') AS beta_admin_role  \gset

INSERT INTO app_user (tenant_id, email, full_name, password_hash, role_id) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001','a@alpha.test','Alpha Admin','x', :'alpha_admin_role'),
  ('bbbbbbbb-0000-0000-0000-000000000002','b@beta.test','Beta Admin','x',  :'beta_admin_role');

-- an item + batch per tenant (platform role may insert batch; it just cannot update/delete)
INSERT INTO category (tenant_id, id, name) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001','a1a1a1a1-0000-0000-0000-000000000001','Electronics'),
  ('bbbbbbbb-0000-0000-0000-000000000002','b1b1b1b1-0000-0000-0000-000000000001','Hardware');
INSERT INTO item (tenant_id, id, sku, name, category_id, base_uom_id)
  SELECT 'aaaaaaaa-0000-0000-0000-000000000001','a2a2a2a2-0000-0000-0000-000000000001','SKU-1','Alpha item',
         'a1a1a1a1-0000-0000-0000-000000000001', u.id FROM unit_of_measure u
   WHERE u.tenant_id='aaaaaaaa-0000-0000-0000-000000000001' AND u.code='pcs';
INSERT INTO item (tenant_id, id, sku, name, category_id, base_uom_id)
  SELECT 'bbbbbbbb-0000-0000-0000-000000000002','b2b2b2b2-0000-0000-0000-000000000001','SKU-1','Beta item',
         'b1b1b1b1-0000-0000-0000-000000000001', u.id FROM unit_of_measure u
   WHERE u.tenant_id='bbbbbbbb-0000-0000-0000-000000000002' AND u.code='pcs';
RESET ROLE;

\echo '--- 1. fail closed: app role with NO tenant context sees nothing ---'
SET ROLE ezitrd_app;
BEGIN;
  SELECT count(*) AS n FROM item \gset
  \if :n
    \echo 'FAIL: rows visible without tenant context'
    SELECT 1/0;
  \endif
  \echo 'PASS no tenant context => 0 rows'
ROLLBACK;

\echo '--- 2. tenant A sees only tenant A ---'
BEGIN;
  SELECT set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  SELECT count(*) AS n_all, count(*) FILTER (WHERE name = 'Alpha item') AS n_own FROM item \gset
  SELECT (:n_all = 1 AND :n_own = 1) AS ok \gset
  \if :ok
    \echo 'PASS tenant A sees only its own item'
  \else
    \echo 'FAIL tenant A isolation'
    SELECT 1/0;
  \endif
  SELECT count(*) = 1 AS ok FROM tenant \gset
  \if :ok
    \echo 'PASS tenant table shows only own tenant'
  \else
    \echo 'FAIL tenant table leak'
    SELECT 1/0;
  \endif
ROLLBACK;

\echo '--- 3. tenant A cannot update or delete tenant B rows (0 rows affected) ---'
BEGIN;
  SELECT set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  UPDATE item SET name = 'hacked' WHERE id = 'b2b2b2b2-0000-0000-0000-000000000001';
  DELETE FROM role_permission WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
COMMIT;
SET ROLE ezitrd_platform;
SELECT (SELECT count(*) FROM item WHERE name = 'Beta item') = 1
   AND (SELECT count(*) FROM role_permission WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') > 0 AS ok \gset
RESET ROLE;
\if :ok
  \echo 'PASS tenant B rows untouched'
\else
  \echo 'FAIL tenant B row modified'
  SELECT 1/0;
\endif

\echo '--- 4. tenant A cannot INSERT a row claiming tenant B (WITH CHECK) ---'
SET ROLE ezitrd_app;
DO $$
BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  BEGIN
    INSERT INTO vendor (tenant_id, name) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','Evil vendor');
    RAISE EXCEPTION 'FAIL: cross-tenant insert succeeded';
  EXCEPTION WHEN insufficient_privilege OR check_violation OR others THEN
    IF SQLERRM LIKE 'FAIL:%' THEN RAISE; END IF;
    RAISE NOTICE 'PASS cross-tenant insert rejected (%)', SQLERRM;
  END;
END $$;

\echo '--- 5. composite FK blocks referencing another tenant''s parent ---'
DO $$
BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  BEGIN
    -- tenant A's context, tenant A's tenant_id, but category_id belongs to tenant B
    INSERT INTO item (tenant_id, sku, name, category_id, base_uom_id)
      SELECT 'aaaaaaaa-0000-0000-0000-000000000001','X','cross-ref',
             'b1b1b1b1-0000-0000-0000-000000000001', u.id FROM unit_of_measure u WHERE u.code = 'pcs' LIMIT 1;
    RAISE EXCEPTION 'FAIL: cross-tenant FK reference accepted';
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE NOTICE 'PASS composite FK rejected cross-tenant reference';
  END;
END $$;

\echo '--- 6. stock ledger is append-only and balance cannot go negative ---'
RESET ROLE;
SET ROLE ezitrd_app;
BEGIN;
  SELECT set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  INSERT INTO batch (id, tenant_id, batch_no, item_id, store_id, source_type, received_date, qty_received, unit_cost)
    SELECT 'c3c3c3c3-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','B-0001',
           'a2a2a2a2-0000-0000-0000-000000000001', s.id, 'opening', current_date, 10, 55.0000
      FROM store s WHERE s.code = 'MAIN';
  INSERT INTO stock_balance (tenant_id, store_id, batch_id, item_id, qty_on_hand)
    SELECT 'aaaaaaaa-0000-0000-0000-000000000001', s.id, 'c3c3c3c3-0000-0000-0000-000000000001',
           'a2a2a2a2-0000-0000-0000-000000000001', 10 FROM store s WHERE s.code = 'MAIN';
  INSERT INTO stock_movement (tenant_id, movement_date, movement_type, item_id, store_id, batch_id, qty_delta, unit_cost, doc_type, doc_id)
    SELECT 'aaaaaaaa-0000-0000-0000-000000000001', current_date, 'opening', 'a2a2a2a2-0000-0000-0000-000000000001',
           s.id, 'c3c3c3c3-0000-0000-0000-000000000001', 10, 55.0000, 'adjustment', gen_random_uuid()
      FROM store s WHERE s.code = 'MAIN';
COMMIT;

DO $$
BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  BEGIN
    UPDATE stock_movement SET qty_delta = 999;
    RAISE EXCEPTION 'FAIL: stock_movement UPDATE allowed';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'PASS stock_movement UPDATE denied (privilege)';
  END;
  BEGIN
    DELETE FROM batch;
    RAISE EXCEPTION 'FAIL: batch DELETE allowed';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'PASS batch DELETE denied (privilege)';
  END;
  BEGIN
    UPDATE stock_balance SET qty_on_hand = -1;
    RAISE EXCEPTION 'FAIL: negative stock allowed';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'PASS negative stock_balance rejected';
  END;
END $$;

-- even the platform role (sees all tenants) cannot rewrite history: privilege revoked, trigger as a second wall
RESET ROLE;
SET ROLE ezitrd_platform;
DO $$
BEGIN
  BEGIN
    UPDATE stock_movement SET qty_delta = 999;
    RAISE EXCEPTION 'FAIL: platform could update stock_movement';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'PASS platform role cannot update stock_movement';
  END;
END $$;
RESET ROLE;

-- the trigger is the second wall: prove it fires even for a superuser
DO $$
BEGIN
  BEGIN
    UPDATE audit_log SET action = 'tampered';
    -- no rows exist yet => trigger (row-level) would not fire; insert one first
  END;
  INSERT INTO audit_log (tenant_id, action) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','smoke.test');
  BEGIN
    UPDATE audit_log SET action = 'tampered';
    RAISE EXCEPTION 'FAIL: audit_log UPDATE allowed for superuser';
  EXCEPTION WHEN integrity_constraint_violation THEN RAISE NOTICE 'PASS audit_log immutable even for superuser (trigger)';
  END;
END $$;

\echo '--- 7. reconciliation view is clean ---'
SET ROLE ezitrd_app;
BEGIN;
  SELECT set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  SELECT count(*) = 0 AS ok FROM v_stock_balance_mismatch \gset
ROLLBACK;
RESET ROLE;
\if :ok
  \echo 'PASS v_stock_balance_mismatch empty'
\else
  \echo 'FAIL stock balance does not match ledger'
  SELECT 1/0;
\endif

\echo '--- 8. gapless numbering ---'
SET ROLE ezitrd_app;
BEGIN;
  SELECT set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  SELECT next_doc_number('SAL') AS n1 \gset
  SELECT next_doc_number('SAL') AS n2 \gset
ROLLBACK;  -- rolled back => numbers released
BEGIN;
  SELECT set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  SELECT next_doc_number('SAL') AS n3 \gset
COMMIT;
RESET ROLE;
\echo :n1 :n2 :n3
SELECT (:'n1' = 'SAL-0001' AND :'n2' = 'SAL-0002' AND :'n3' = 'SAL-0001') AS ok \gset
\if :ok
  \echo 'PASS numbering is gapless across rollback'
\else
  \echo 'FAIL numbering'
  SELECT 1/0;
\endif

\echo '--- 9. pre-login tenant resolution works for the app role without exposing other tenants ---'
SET ROLE ezitrd_app;
-- no tenant context set: direct reads of tenant must return nothing, but resolve_tenant() must still work
SELECT (SELECT count(*) FROM resolve_tenant('alpha')) = 1
   AND (SELECT count(*) FROM resolve_tenant('does-not-exist')) = 0
   AND (SELECT count(*) FROM tenant) = 0 AS ok \gset
RESET ROLE;
\if :ok
  \echo 'PASS resolve_tenant works; direct tenant table read is closed without context'
\else
  \echo 'FAIL tenant resolution'
  SELECT 1/0;
\endif

\echo '--- 9b. app role cannot touch platform-only tables ---'
SET ROLE ezitrd_app;
DO $$
BEGIN
  BEGIN PERFORM 1 FROM platform_admin; RAISE EXCEPTION 'FAIL: app read platform_admin';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'PASS app cannot read platform_admin'; END;
  BEGIN PERFORM 1 FROM pending_signup; RAISE EXCEPTION 'FAIL: app read pending_signup';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'PASS app cannot read pending_signup'; END;
  BEGIN INSERT INTO tenant (subdomain, company_name) VALUES ('evil','Evil'); RAISE EXCEPTION 'FAIL: app inserted tenant';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'PASS app cannot create tenants'; END;
END $$;
RESET ROLE;

\echo '--- 10. coverage lint passes ---'
SELECT assert_rls_coverage();
\echo 'ALL SMOKE TESTS PASSED'
