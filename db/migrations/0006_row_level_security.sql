-- 0006_row_level_security.sql  (run as ezitrd_migrator)
-- Enables FORCED row-level security on every table that has a tenant_id column, plus the tenant table itself.
--
-- Policy semantics (fail closed):
--   tenant_id = current_tenant_id()   where current_tenant_id() reads the transaction-local setting app.tenant_id.
--   If the setting is missing/empty => NULL => comparison is NULL => zero rows visible, writes rejected.
-- FORCE means even the table owner is subject to the policy. Only roles with BYPASSRLS (ezitrd_platform) skip it.
SET ROLE ezitrd_migrator;

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.table_name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',  r.table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', r.table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON public.%I
         USING (tenant_id = current_tenant_id())
         WITH CHECK (tenant_id = current_tenant_id())', r.table_name);
  END LOOP;
END
$$;

-- The tenant table is keyed by id, not tenant_id.
ALTER TABLE tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant
  USING (id = current_tenant_id())
  WITH CHECK (id = current_tenant_id());

-- ---------------------------------------------------------------------------
-- Migration lint. Call after EVERY migration run in CI and in deployment:  SELECT assert_rls_coverage();
-- Fails if any public table is neither (a) tenant-scoped with forced RLS + policy, nor (b) on the platform allow-list.
-- Add a table to the allow-list ONLY with a written reason in the migration that adds it.
-- ---------------------------------------------------------------------------
CREATE FUNCTION assert_rls_coverage() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  platform_tables text[] := ARRAY[
    'plan','platform_admin','reserved_subdomain','signup_attempt','pending_signup',   -- platform-only, no tenant data
    'schema_migrations','_migrations','kysely_migration','kysely_migration_lock'  -- migration bookkeeping (whichever runner is used)
  ];
  bad text;
BEGIN
  -- 1. tables with tenant_id must have RLS enabled + forced + the tenant_isolation policy
  SELECT string_agg(c.relname, ', ') INTO bad
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
  WHERE c.relkind = 'r'
    AND EXISTS (SELECT 1 FROM pg_attribute a
                WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
    AND NOT (c.relrowsecurity AND c.relforcerowsecurity
             AND EXISTS (SELECT 1 FROM pg_policies p
                         WHERE p.schemaname = 'public' AND p.tablename = c.relname AND p.policyname = 'tenant_isolation'));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RLS coverage failure: tables with tenant_id but missing forced RLS/policy: %', bad;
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

  -- 3. tenant table itself
  IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'public.tenant'::regclass AND c.relrowsecurity AND c.relforcerowsecurity) THEN
    RAISE EXCEPTION 'RLS coverage failure: tenant table does not have forced RLS';
  END IF;
END
$$;

SELECT assert_rls_coverage();
