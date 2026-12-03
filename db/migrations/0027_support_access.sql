-- 0027: platform admin console step 7 (D-153, docs/plans/platform-admin.md §3.9): support access with the business's
-- consent. A business Admin opens a grant for 24 h; EziTrd staff may then open that business READ-ONLY. Both tables
-- belong to the business (tenant_id + RLS), so the business sees them and nobody else can.
SET ROLE ezitrd_migrator;

CREATE TABLE support_grant (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  granted_by  uuid NOT NULL,
  reason      text CHECK (reason IS NULL OR length(reason) <= 500),
  granted_at  timestamptz NOT NULL DEFAULT now(),
  until       timestamptz NOT NULL CHECK (until > granted_at),
  ended_at    timestamptz,
  ended_by    uuid,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, granted_by) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, ended_by)   REFERENCES app_user (tenant_id, id)
);
-- One open grant per business at a time (an expired one is ended by the next grant before it inserts).
CREATE UNIQUE INDEX support_grant_one_open ON support_grant (tenant_id) WHERE ended_at IS NULL;
SELECT apply_tenant_rls('public.support_grant');
GRANT SELECT, INSERT, UPDATE ON support_grant TO ezitrd_app;
GRANT SELECT, INSERT, UPDATE ON support_grant TO ezitrd_platform;

-- What support opened: one row per request made with a support token. Append-only for the app role.
CREATE TABLE support_access_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  grant_id    uuid NOT NULL,
  staff_id    uuid NOT NULL,            -- platform_admin.id (a different database role's table: no foreign key)
  staff_name  text NOT NULL,
  path        text NOT NULL,            -- no query string: it can hold search terms
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, grant_id) REFERENCES support_grant (tenant_id, id)
);
CREATE INDEX support_access_log_tenant ON support_access_log (tenant_id, created_at DESC);
SELECT apply_tenant_rls('public.support_access_log');
GRANT SELECT, INSERT ON support_access_log TO ezitrd_app;
GRANT SELECT, INSERT ON support_access_log TO ezitrd_platform;
