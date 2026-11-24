-- 0016_default_tax_rates.sql  (run as ezitrd_migrator)
-- D-126 (owner, 2026-11-24): VAT 15 % and withholding 3 % are system-wide DEFAULTS. They are data, not code.
-- When a tenant turns tax on and owns no rate of a kind, the API copies that kind's default into the tenant's
-- own tax_rate rows (audited). After that the tenant edits its rows as before. Changing a default here never
-- touches existing tenants' rates or posted documents (documents copy the rate at posting).
SET ROLE ezitrd_migrator;

-- Platform reference table: one default per kind, no tenant data, so no tenant_id and no RLS.
-- Allow-listed in assert_rls_coverage() below. Reason: it holds the same values for every tenant, like `plan`.
CREATE TABLE platform_tax_default (
  kind      text PRIMARY KEY CHECK (kind IN ('vat','withholding')),
  name      text NOT NULL,
  rate_pct  numeric(7,4) NOT NULL CHECK (rate_pct >= 0)
);

INSERT INTO platform_tax_default (kind, name, rate_pct) VALUES
  ('vat',         'VAT 15%',        15),
  ('withholding', 'Withholding 3%',  3);

-- The API (tenant request path) only READS the defaults, like `plan`. Only the platform role may change them.
GRANT SELECT ON platform_tax_default TO ezitrd_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON platform_tax_default TO ezitrd_platform;

-- Same function as 0006, with platform_tax_default added to the allow-list.
CREATE OR REPLACE FUNCTION assert_rls_coverage() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  platform_tables text[] := ARRAY[
    'plan','platform_admin','reserved_subdomain','signup_attempt','pending_signup',   -- platform-only, no tenant data
    'platform_tax_default',                                                           -- D-126 default rates, same for all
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
