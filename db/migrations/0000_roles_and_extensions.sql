-- 0000_roles_and_extensions.sql
-- Run ONCE per environment as a PostgreSQL superuser (or a role allowed to CREATE ROLE / EXTENSION).
-- Replace the placeholder passwords before running anywhere real; load real ones from your secret store.
--
-- Three database roles, three jobs:
--   ezitrd_migrator  owns the schema; runs migrations. Never used by the running app.
--   ezitrd_app       used by the API for ALL tenant requests. NOBYPASSRLS, not an owner => RLS always applies.
--   ezitrd_platform  sees every tenant through the platform_access policy (0022, D-150), NOT through BYPASSRLS.
--                    Used ONLY by: signup/provisioning, platform console, trial-expiry and other
--                    cross-tenant jobs. Keep its pool tiny and its code path separate and reviewed.
--
-- Runs as a superuser locally, or as the admin login of a managed database (CREATEROLE, owner of the database,
-- no BYPASSRLS; AletCloud). Nothing here needs more than that. Re-run by every `pnpm db:bootstrap`.

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid() on older builds, digest helpers
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive email

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ezitrd_migrator') THEN
    CREATE ROLE ezitrd_migrator LOGIN PASSWORD 'CHANGE_ME_MIGRATOR' NOSUPERUSER NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ezitrd_app') THEN
    CREATE ROLE ezitrd_app LOGIN PASSWORD 'CHANGE_ME_APP' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ezitrd_platform') THEN
    CREATE ROLE ezitrd_platform LOGIN PASSWORD 'CHANGE_ME_PLATFORM' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  -- D-150: databases bootstrapped before 2026-12-01 created this role with BYPASSRLS. Take it away (only a
  -- superuser can, which is what those databases were bootstrapped with). Migration 0022 must be applied too,
  -- or the platform role sees no tenant rows: run `pnpm db:migrate` right after.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ezitrd_platform' AND rolbypassrls) THEN
    ALTER ROLE ezitrd_platform NOBYPASSRLS;
  END IF;
END
$$;

-- The migrator needs to create objects in the public schema; nobody else may.
GRANT CREATE, USAGE ON SCHEMA public TO ezitrd_migrator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO ezitrd_app, ezitrd_platform;
-- ezitrd_platform owns the SECURITY DEFINER function resolve_tenant() (see 0001). Changing a function's owner
-- requires (a) the migrator to be able to SET ROLE to the new owner and (b) the new owner to have CREATE on the
-- schema. Consequence: the migrator credential can act as ezitrd_platform. That credential is used only by
-- deployment tooling, never by the running app; guard it accordingly.
GRANT ezitrd_platform TO ezitrd_migrator;
GRANT CREATE ON SCHEMA public TO ezitrd_platform;
