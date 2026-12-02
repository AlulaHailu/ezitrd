-- 0024_platform_admin.sql  (run as ezitrd_migrator)
-- Platform admin console, step 1 (D-153, docs/plans/platform-admin.md): staff accounts, sign-in with a password AND an
-- authenticator code, short sessions, recovery codes, and the console's own append-only audit log.
-- All four tables are platform-level (no tenant_id, allow-listed below with the reason); `ezitrd_app` gets NO privilege
-- on any of them, so a business request can never read or change staff, sessions or the console log. Only the platform
-- role touches them (code under packages/api/src/platform/admin).
--
-- Column named target_tenant_id on purpose (not tenant_id): assert_rls_coverage() treats every table with a tenant_id
-- column as a tenant table that needs RLS.
SET ROLE ezitrd_migrator;

-- 1. Staff. password_hash holds the marker '!invite-pending' until the setup link is used (as app_user does).
ALTER TABLE platform_admin
  ADD COLUMN role             text        NOT NULL DEFAULT 'support' CHECK (role IN ('owner', 'support')),
  ADD COLUMN setup_token_hash text,                       -- sha256 of the one-time setup link token; cleared after use
  ADD COLUMN setup_expires_at timestamptz,
  ADD COLUMN totp_enabled_at  timestamptz,                -- NULL = no authenticator yet = no sign-in
  ADD COLUMN totp_last_step   bigint,                     -- last accepted 30 s step: a code works once (replay)
  ADD COLUMN failed_count     int         NOT NULL DEFAULT 0,
  ADD COLUMN locked_until     timestamptz,
  ADD COLUMN last_sign_in_at  timestamptz;
CREATE UNIQUE INDEX platform_admin_setup_token ON platform_admin (setup_token_hash) WHERE setup_token_hash IS NOT NULL;

-- 2. Sessions: one refresh family per sign-in (rotating token, hashed), idle 15 min and 8 h at most (expires_at is
--    carried over on rotation, so rotating never extends the 8 hours).
CREATE TABLE platform_session (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id         uuid NOT NULL REFERENCES platform_admin(id) ON DELETE CASCADE,
  family_id        uuid NOT NULL,
  refresh_hash     text NOT NULL UNIQUE,
  ip               inet,
  user_agent       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  revoked_at       timestamptz
);
CREATE INDEX platform_session_live ON platform_session (family_id) WHERE revoked_at IS NULL;
CREATE INDEX platform_session_admin ON platform_session (admin_id);

-- 3. One-time recovery codes (sha256 of the code, 10 per person, shown once at setup).
CREATE TABLE platform_recovery_code (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id   uuid NOT NULL REFERENCES platform_admin(id) ON DELETE CASCADE,
  code_hash  text NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (admin_id, code_hash)
);

-- 4. The console's audit log: every sign-in (ok and failed) and every action. Append-only: no UPDATE, no DELETE.
CREATE TABLE platform_audit (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  admin_id         uuid REFERENCES platform_admin(id) ON DELETE SET NULL,
  admin_email      citext,                      -- as typed, also for a sign-in with an unknown email
  action           text NOT NULL,
  target_tenant_id uuid,                        -- the business an action was about (no FK: history outlives it)
  entity_type      text,
  entity_id        uuid,
  before_data      jsonb,
  after_data       jsonb,
  ip               inet
);
CREATE INDEX platform_audit_time ON platform_audit (created_at DESC);
CREATE INDEX platform_audit_tenant ON platform_audit (target_tenant_id, created_at DESC) WHERE target_tenant_id IS NOT NULL;

-- Grants: platform role only (there are no default privileges on purpose, 0007).
GRANT SELECT, INSERT, UPDATE, DELETE ON platform_session, platform_recovery_code TO ezitrd_platform;
GRANT SELECT, INSERT ON platform_audit TO ezitrd_platform;
-- (platform_admin keeps the grants it got in 0007: ALL for the platform role, none for the app.)

-- 5. The coverage lint knows the new tables. Same function as 0022 plus the three names (no tenant data in any).
CREATE OR REPLACE FUNCTION assert_rls_coverage() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  platform_tables text[] := ARRAY[
    'plan','platform_admin','reserved_subdomain','signup_attempt','pending_signup',   -- platform-only, no tenant data
    'platform_tax_default',                                                           -- D-126 default rates, same for all
    'platform_session','platform_recovery_code','platform_audit',                    -- console staff: sessions, recovery codes, audit (0024)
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
