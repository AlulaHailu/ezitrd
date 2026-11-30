-- 0021_language.sql  (run as ezitrd_migrator)
-- D-149 step 1 (docs/plans/amharic.md): the language each user sees the screens in.
--   app_user.language        per user: an owner may read English while the storekeeper reads Amharic.
--   tenant.default_language  what new users of the company start with; filled from the signup language.
-- The calendar stays one setting per company (D-110). The app may change a user's language (it already has
-- UPDATE on app_user); the company default is written only by the platform (signup) for now.
SET ROLE ezitrd_migrator;

ALTER TABLE tenant   ADD COLUMN default_language text NOT NULL DEFAULT 'en' CHECK (default_language IN ('en','am'));
ALTER TABLE app_user ADD COLUMN language         text NOT NULL DEFAULT 'en' CHECK (language IN ('en','am'));

-- Workspaces created from an Amharic signup before this migration: company default and users to Amharic.
-- The migrator has NOBYPASSRLS and RLS is forced, so this runs as ezitrd_platform (as in 0017).
SET ROLE ezitrd_platform;
UPDATE tenant t SET default_language = s.language
  FROM pending_signup s
 WHERE s.created_tenant_id = t.id AND s.language = 'am';
UPDATE app_user u SET language = 'am'
  FROM tenant t
 WHERE t.id = u.tenant_id AND t.default_language = 'am';
SET ROLE ezitrd_migrator;
