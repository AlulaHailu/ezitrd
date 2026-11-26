-- 0018_tenant_files.sql  (run as ezitrd_migrator)
-- D-135: uploaded files (today only the logo) are stored IN the database, not on the server's disk.
-- The hosting app platform loses its files on every deploy; logos are small (re-encoded PNG, at most 512 px),
-- and keeping them here means backups cover them and RLS isolates them like every other tenant row.
--
-- tenant.logo_path keeps its meaning: the key of the current logo (tenants/<tenant_id>/logo-<hash>.png).
-- The key is built by the server from the verified tenant id, never from client input.
SET ROLE ezitrd_migrator;

CREATE TABLE tenant_file (
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  key           text NOT NULL,
  content_type  text NOT NULL CHECK (content_type IN ('image/png')),
  data          bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 1048576),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key)
);

SELECT apply_tenant_rls('public.tenant_file');

-- The app adds a file, reads it, and deletes the old one when a logo is replaced or removed. Files never change.
GRANT SELECT, INSERT, DELETE ON tenant_file TO ezitrd_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_file TO ezitrd_platform;

-- Logos uploaded before this migration exist only on disk and can no longer be served: clear the pointer so
-- the screens show the default logo instead of a broken image. The tenant uploads the logo again.
-- RLS is forced, so this runs as ezitrd_platform (BYPASSRLS; the migrator is a member), as in 0017.
SET ROLE ezitrd_platform;
UPDATE tenant SET logo_path = NULL WHERE logo_path IS NOT NULL;
SET ROLE ezitrd_migrator;
