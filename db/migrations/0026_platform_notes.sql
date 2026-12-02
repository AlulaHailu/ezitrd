-- 0026: platform admin console step 4 (D-153): internal notes and follow-up dates per business (platform-only).
-- The business column is called business_id, not tenant_id, on purpose: a table with tenant_id must carry the tenant
-- RLS policies, and these notes are about a business, never visible to it.
CREATE TABLE tenant_note (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES tenant(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES platform_admin(id) ON DELETE SET NULL,
  body        text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  follow_up   date,                 -- Addis Ababa date; shown on the Overview that day
  done_at     timestamptz
);
CREATE INDEX tenant_note_business ON tenant_note (business_id, created_at DESC);
CREATE INDEX tenant_note_follow_up ON tenant_note (follow_up) WHERE follow_up IS NOT NULL AND done_at IS NULL;
GRANT SELECT, INSERT, UPDATE ON tenant_note TO ezitrd_platform;

CREATE OR REPLACE FUNCTION assert_rls_coverage() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  platform_tables text[] := ARRAY[
    'plan','platform_admin','reserved_subdomain','signup_attempt','pending_signup',   -- platform-only, no tenant data
    'platform_tax_default',                                                           -- D-126 default rates, same for all
    'platform_session','platform_recovery_code','platform_audit',                    -- console staff: sessions, recovery codes, audit (0024)
    'platform_setting','platform_holiday',                                            -- console settings: VAT, rest day, holidays (0025)
    'tenant_note',                                                                    -- console notes and follow-ups (0026)
    'schema_migrations','_migrations','kysely_migration','kysely_migration_lock'  -- migration bookkeeping (whichever runner is used)
  ];
  bad text;
BEGIN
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

  SELECT string_agg(p.tablename || '.' || p.policyname, ', ') INTO bad
  FROM pg_policies p
  WHERE p.schemaname = 'public'
    AND NOT (p.policyname = 'tenant_isolation' AND p.roles = '{public}')
    AND NOT (p.policyname = 'platform_access' AND p.roles = '{ezitrd_platform}' AND p.permissive = 'PERMISSIVE'
             AND p.qual = 'true' AND p.with_check = 'true');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RLS coverage failure: unexpected or widened policies: %', bad;
  END IF;

  IF pg_has_role('ezitrd_app', 'ezitrd_platform', 'MEMBER') OR pg_has_role('ezitrd_app', 'ezitrd_migrator', 'MEMBER') THEN
    RAISE EXCEPTION 'RLS coverage failure: ezitrd_app is a member of ezitrd_platform or ezitrd_migrator';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ezitrd_app' AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'RLS coverage failure: ezitrd_app is superuser or has BYPASSRLS';
  END IF;
END
$$;

SELECT assert_rls_coverage();
