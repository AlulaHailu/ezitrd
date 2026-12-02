-- 0025_platform_billing.sql  (run as ezitrd_migrator)
-- Platform admin console, step 2 (D-153, docs/plans/platform-admin.md §3.5, §3.10): money is recorded, not inferred.
--  * subscription_payment: net / VAT / total, period, reference, who recorded it, void (never deleted).
--  * platform_setting (one row: VAT registration, rate, threshold, weekly rest day) and platform_holiday (date list).
--  * tenant.grace_ends_at: last day of the 3-working-day grace after a paid period ends.
-- Platform-only tables: `ezitrd_app` gets no privilege on them. VAT rate 15 % is seeded DATA (owner, 2026-12-02,
-- editable), never a constant in code.
SET ROLE ezitrd_migrator;

-- 1. Payments
ALTER TABLE subscription_payment
  ADD COLUMN reference    text,
  ADD COLUMN recorded_by  uuid REFERENCES platform_admin(id) ON DELETE SET NULL,   -- NULL = CLI / backfill
  ADD COLUMN note         text,
  ADD COLUMN period       text CHECK (period IN ('month', 'year')),
  ADD COLUMN net_amount   numeric(18,2),
  ADD COLUMN vat_amount   numeric(18,2) NOT NULL DEFAULT 0 CHECK (vat_amount >= 0),
  ADD COLUMN vat_rate_pct numeric(5,2)  NOT NULL DEFAULT 0 CHECK (vat_rate_pct >= 0),   -- the rate it was recorded with
  ADD COLUMN voided_at    timestamptz,
  ADD COLUMN voided_by    uuid REFERENCES platform_admin(id) ON DELETE SET NULL,
  ADD COLUMN void_reason  text;
UPDATE subscription_payment SET net_amount = amount WHERE net_amount IS NULL;
ALTER TABLE subscription_payment
  ALTER COLUMN net_amount SET NOT NULL,
  ADD CONSTRAINT subscription_payment_total CHECK (amount = net_amount + vat_amount),
  ADD CONSTRAINT subscription_payment_void CHECK (voided_at IS NULL OR (void_reason IS NOT NULL AND length(btrim(void_reason)) > 0));
-- Platform role may change a payment only through the void columns (code enforces it; no DELETE is ever issued).
REVOKE DELETE ON subscription_payment FROM ezitrd_platform;

-- 2. Platform settings (exactly one row) and the public-holiday list
CREATE TABLE platform_setting (
  id                 boolean PRIMARY KEY DEFAULT true CHECK (id),
  vat_registered     boolean NOT NULL DEFAULT false,
  vat_number         text,
  vat_from           date,
  vat_rate_pct       numeric(5,2) NOT NULL DEFAULT 15 CHECK (vat_rate_pct >= 0 AND vat_rate_pct < 100),
  vat_threshold      numeric(18,2) CHECK (vat_threshold IS NULL OR vat_threshold > 0),   -- empty until the accountant confirms it
  rest_day           smallint NOT NULL DEFAULT 0 CHECK (rest_day BETWEEN 0 AND 6),         -- 0 = Sunday
  grace_working_days smallint NOT NULL DEFAULT 3 CHECK (grace_working_days BETWEEN 0 AND 30),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT vat_registered OR (vat_number IS NOT NULL AND vat_from IS NOT NULL))
);
INSERT INTO platform_setting (id) VALUES (true);

CREATE TABLE platform_holiday (
  day  date PRIMARY KEY,
  name text NOT NULL
);

GRANT SELECT, INSERT, UPDATE ON platform_setting TO ezitrd_platform;
GRANT SELECT, INSERT, UPDATE, DELETE ON platform_holiday TO ezitrd_platform;

-- 3. Grace
ALTER TABLE tenant ADD COLUMN grace_ends_at date;   -- last day of grace (Addis Ababa date); set only while status = 'grace'

-- 4. Backfill: payments that billing:activate confirmed before this migration have an audit entry but no payment row.
SET ROLE ezitrd_platform;
INSERT INTO subscription_payment (tenant_id, subscription_id, amount, net_amount, method, status, paid_at, period, reference, note)
SELECT a.tenant_id, s.id, (a.after_data->>'amount')::numeric, (a.after_data->>'amount')::numeric,
       'manual', 'paid', a.occurred_at, a.after_data->>'period', NULL, 'Backfilled from the audit log (0025)'
FROM audit_log a
JOIN subscription s ON s.tenant_id = a.tenant_id
                   AND s.period_start = (a.after_data->>'period_start')::date
                   AND s.period_end   = (a.after_data->>'period_end')::date
WHERE a.action = 'tenant.activate'
  AND a.after_data->>'amount' ~ '^[0-9]+(\.[0-9]+)?$'
  AND (a.after_data->>'amount')::numeric > 0
  AND a.after_data->>'period' IN ('month', 'year')
  AND NOT EXISTS (SELECT 1 FROM subscription_payment p WHERE p.tenant_id = s.tenant_id AND p.subscription_id = s.id);
RESET ROLE;
SET ROLE ezitrd_migrator;

-- 5. Coverage lint knows the two new platform-only tables.
CREATE OR REPLACE FUNCTION assert_rls_coverage() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  platform_tables text[] := ARRAY[
    'plan','platform_admin','reserved_subdomain','signup_attempt','pending_signup',   -- platform-only, no tenant data
    'platform_tax_default',                                                           -- D-126 default rates, same for all
    'platform_session','platform_recovery_code','platform_audit',                    -- console staff: sessions, recovery codes, audit (0024)
    'platform_setting','platform_holiday',                                            -- console settings: VAT, rest day, holidays (0025)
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
