-- 0009_auth_tokens.sql  (run as ezitrd_migrator)
-- Phase 1 additions found while building auth:
--   1. apply_tenant_rls(table): reusable version of the 0006 loop body (migrations README, gap #4).
--   2. app_user.token_version: the JWT `ver` claim. Bumped on password change, deactivation, role change and
--      "log out everywhere"; any access token carrying an older value is rejected.
--   3. auth_token: hashed one-time tokens for password reset and user invites.
--   4. Q18 / D-35 (DECIDED 2026-11-23): no negative-stock toggle in R1, so the app may no longer change
--      tenant.allow_negative_stock. The column stays reserved.
SET ROLE ezitrd_migrator;

-- ---------------------------------------------------------------------------
-- 1. Reusable RLS helper. Every future migration that adds a tenant table calls:
--      SELECT apply_tenant_rls('public.<table>');
--    then its own GRANT lines, then assert_rls_coverage() runs (the migration runner does this).
-- ---------------------------------------------------------------------------
CREATE FUNCTION apply_tenant_rls(p_table regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', p_table);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', p_table);
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', p_table);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON %s
       USING (tenant_id = current_tenant_id())
       WITH CHECK (tenant_id = current_tenant_id())', p_table);
END $$;
REVOKE ALL ON FUNCTION apply_tenant_rls(regclass) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- 2. Token version for access-token revocation
-- ---------------------------------------------------------------------------
ALTER TABLE app_user ADD COLUMN token_version int NOT NULL DEFAULT 1 CHECK (token_version >= 1);

-- ---------------------------------------------------------------------------
-- 3. One-time tokens (password reset, invite). Only the SHA-256 hash of the token is stored.
--    Rows are never deleted by the app; used_at marks single use. A cleanup job can purge old rows later.
-- ---------------------------------------------------------------------------
CREATE TABLE auth_token (
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL,
  purpose     text NOT NULL CHECK (purpose IN ('reset','invite')),
  token_hash  text NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX auth_token_hash ON auth_token (tenant_id, token_hash);
CREATE INDEX auth_token_user ON auth_token (tenant_id, user_id, purpose) WHERE used_at IS NULL;

SELECT apply_tenant_rls('public.auth_token');

GRANT SELECT, INSERT, UPDATE ON auth_token TO ezitrd_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_token TO ezitrd_platform;

-- ---------------------------------------------------------------------------
-- 4. Q18: the app can no longer flip the reserved negative-stock flag.
-- ---------------------------------------------------------------------------
REVOKE UPDATE (allow_negative_stock) ON tenant FROM ezitrd_app;
