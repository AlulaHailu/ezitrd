-- 0022_platform_access_policy.sql  (run as ezitrd_migrator)
-- D-150: the platform role reaches every tenant through a POLICY instead of the BYPASSRLS attribute.
--
-- Why: managed PostgreSQL (AletCloud, tested 2026-12-01 on PostgreSQL 16.15) gives an admin login with CREATEROLE
-- but without BYPASSRLS, and PostgreSQL 16 lets only a BYPASSRLS role create another BYPASSRLS role. With this
-- policy the whole setup lives in our own migrations and works on any host where we are not superuser.
--
-- Same power as before, nothing more:
--   tenant_isolation  (every role)          tenant_id = current_tenant_id()        unchanged, the app's only policy
--   platform_access   (ezitrd_platform ONLY) USING (true) WITH CHECK (true)       all rows, as BYPASSRLS gave
-- Policies are OR-ed, so the app role still sees only the tenant set by withTenant(). Table privileges are
-- unchanged: the platform role still cannot UPDATE/DELETE batch, stock_movement or audit_log (0007).
--
-- Members of ezitrd_platform inherit the policy. ezitrd_migrator is a member (0000; it already could SET ROLE to
-- it), so migrations and backups (pg_dump --enable-row-security as the migrator) also see every tenant.
-- assert_rls_coverage() below refuses a schema where ezitrd_app is a member of either role.
--
-- The BYPASSRLS attribute itself is removed from ezitrd_platform by 0000 (bootstrap), because only a superuser or
-- a BYPASSRLS role may change it; the migrator cannot.
SET ROLE ezitrd_migrator;

-- 1. The helper every tenant table goes through (0009) now creates both policies.
CREATE OR REPLACE FUNCTION apply_tenant_rls(p_table regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', p_table);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', p_table);
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', p_table);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON %s
       USING (tenant_id = current_tenant_id())
       WITH CHECK (tenant_id = current_tenant_id())', p_table);
  EXECUTE format('DROP POLICY IF EXISTS platform_access ON %s', p_table);
  EXECUTE format(
    'CREATE POLICY platform_access ON %s AS PERMISSIVE FOR ALL TO ezitrd_platform
       USING (true) WITH CHECK (true)', p_table);
END $$;
REVOKE ALL ON FUNCTION apply_tenant_rls(regclass) FROM PUBLIC;

-- 2. Every existing tenant table, and the tenant table itself (keyed by id).
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    WHERE c.relkind = 'r'
      AND EXISTS (SELECT 1 FROM pg_attribute a
                  WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
  LOOP
    EXECUTE format('CREATE POLICY platform_access ON public.%I AS PERMISSIVE FOR ALL TO ezitrd_platform
                      USING (true) WITH CHECK (true)', r.relname);
  END LOOP;
END
$$;
CREATE POLICY platform_access ON tenant AS PERMISSIVE FOR ALL TO ezitrd_platform USING (true) WITH CHECK (true);

-- 3. The migration lint (latest version was 0016) also checks the platform policy and role membership.
CREATE OR REPLACE FUNCTION assert_rls_coverage() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  platform_tables text[] := ARRAY[
    'plan','platform_admin','reserved_subdomain','signup_attempt','pending_signup',   -- platform-only, no tenant data
    'platform_tax_default',                                                           -- D-126 default rates, same for all
    'schema_migrations','_migrations','kysely_migration','kysely_migration_lock'  -- migration bookkeeping (whichever runner is used)
  ];
  bad text;
BEGIN
  -- 1. tables with tenant_id (and the tenant table) must have RLS enabled + forced + both policies
  SELECT string_agg(c.relname, ', ') INTO bad
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
  WHERE c.relkind = 'r'
    AND (c.relname = 'tenant'
         OR EXISTS (SELECT 1 FROM pg_attribute a
                    WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped))
    AND NOT (c.relrowsecurity AND c.relforcerowsecurity
             AND EXISTS (SELECT 1 FROM pg_policies p
                         WHERE p.schemaname = 'public' AND p.tablename = c.relname
                           AND p.policyname = 'tenant_isolation')
             AND EXISTS (SELECT 1 FROM pg_policies p
                         WHERE p.schemaname = 'public' AND p.tablename = c.relname
                           AND p.policyname = 'platform_access'));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RLS coverage failure: tables with tenant_id but missing forced RLS, tenant_isolation or platform_access: %', bad;
  END IF;

  -- 2. tables without tenant_id must be allow-listed (tenant itself is special-cased: keyed by id)
  SELECT string_agg(c.relname, ', ') INTO bad
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
  WHERE c.relkind = 'r'
    AND NOT EXISTS (SELECT 1 FROM pg_attribute a
                    WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
    AND c.relname <> 'tenant'
    AND NOT (c.relname = ANY (platform_tables));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RLS coverage failure: tables without tenant_id and not allow-listed: %', bad;
  END IF;

  -- 3. only the two known policies exist, and platform_access is for ezitrd_platform alone and lets it see all rows
  --    (a widened platform_access would hand every tenant to every role)
  SELECT string_agg(p.tablename || '.' || p.policyname, ', ') INTO bad
  FROM pg_policies p
  WHERE p.schemaname = 'public'
    AND NOT (p.policyname = 'tenant_isolation' AND p.roles = '{public}')
    AND NOT (p.policyname = 'platform_access' AND p.roles = '{ezitrd_platform}' AND p.permissive = 'PERMISSIVE'
             AND p.qual = 'true' AND p.with_check = 'true');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RLS coverage failure: unexpected or widened policies: %', bad;
  END IF;

  -- 4. the request-path role must never hold the platform role's privileges (directly or through the migrator)
  IF pg_has_role('ezitrd_app', 'ezitrd_platform', 'MEMBER') OR pg_has_role('ezitrd_app', 'ezitrd_migrator', 'MEMBER') THEN
    RAISE EXCEPTION 'RLS coverage failure: ezitrd_app is a member of ezitrd_platform or ezitrd_migrator';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ezitrd_app' AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'RLS coverage failure: ezitrd_app is superuser or has BYPASSRLS';
  END IF;
END
$$;

SELECT assert_rls_coverage();
