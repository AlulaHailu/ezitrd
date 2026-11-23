-- 0001_platform_and_tenancy.sql
-- Run as ezitrd_migrator.
-- Platform-level tables (no tenant_id) + tenant, users, roles, stores, audit, notifications, numbering.
--
-- CONVENTIONS used in every migration:
--   * every tenant-owned table: tenant_id uuid NOT NULL REFERENCES tenant(id)
--   * every tenant-owned table: UNIQUE (tenant_id, id) so children can use composite FKs (tenant_id, parent_id)
--     => a row can never reference a parent that belongs to another tenant
--   * ids are uuid (gen_random_uuid()); money numeric(18,2); qty numeric(18,3); unit cost numeric(18,4)

SET ROLE ezitrd_migrator;

-- ---------------------------------------------------------------------------
-- Generic helpers
-- ---------------------------------------------------------------------------
CREATE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed (append-only table)', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END $$;

-- Current tenant from the transaction-local setting. NULL => policies evaluate to NULL => no rows (fail closed).
CREATE FUNCTION current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

-- ---------------------------------------------------------------------------
-- Platform tables (NO tenant_id). The app role gets no access, or read-only, see 0007.
-- ---------------------------------------------------------------------------
CREATE TABLE plan (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             text NOT NULL UNIQUE,
  name             text NOT NULL,
  price_monthly    numeric(18,2) NOT NULL DEFAULT 0 CHECK (price_monthly >= 0),  -- PRICING NOT DECIDED
  currency         char(3) NOT NULL DEFAULT 'ETB',
  max_users        int,            -- NULL = unlimited
  max_stores       int,
  max_items        int,
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform_admin (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          citext NOT NULL UNIQUE,
  full_name      text NOT NULL,
  password_hash  text NOT NULL,
  totp_secret    text,              -- encrypt at application level
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reserved_subdomain (
  name text PRIMARY KEY CHECK (name = lower(name))
);

CREATE TABLE signup_attempt (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email       citext,
  subdomain   text,
  ip          inet,
  outcome     text NOT NULL,        -- 'ok' | 'rate_limited' | 'bot' | 'duplicate' | ...
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX signup_attempt_ip_time ON signup_attempt (ip, created_at DESC);

-- Self-signup holds the request here until the email link is clicked; ONLY THEN is the tenant created
-- (mockup Signup: "We send a link to confirm your email before the workspace is created").
-- Platform-only. Delete expired/consumed rows with a periodic job.
CREATE TABLE pending_signup (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          citext NOT NULL,
  full_name      text NOT NULL,
  company_name   text NOT NULL,
  subdomain      text NOT NULL CHECK (subdomain ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$'),
  password_hash  text NOT NULL,                 -- hash already, never the plain password
  token_hash     text NOT NULL UNIQUE,          -- hash of the emailed one-time token
  ip             inet,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  consumed_at    timestamptz
);
CREATE INDEX pending_signup_subdomain ON pending_signup (subdomain) WHERE consumed_at IS NULL;

-- ---------------------------------------------------------------------------
-- tenant
-- ---------------------------------------------------------------------------
CREATE TABLE tenant (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subdomain                text NOT NULL UNIQUE
                             CHECK (subdomain ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$'),  -- 3..30 chars, no leading/trailing '-'
  company_name             text NOT NULL,
  logo_path                text,
  brand_color              text NOT NULL DEFAULT '#0F6E56' CHECK (brand_color ~ '^#[0-9A-Fa-f]{6}$'),
  status                   text NOT NULL DEFAULT 'trial'
                             CHECK (status IN ('trial','active','grace','read_only','closed')),
  trial_ends_at            timestamptz,
  plan_id                  uuid REFERENCES plan(id),
  base_currency            char(3) NOT NULL DEFAULT 'ETB',
  calendar_pref            text NOT NULL DEFAULT 'gregorian' CHECK (calendar_pref IN ('gregorian','ethiopian')),
  timezone                 text NOT NULL DEFAULT 'Africa/Addis_Ababa',
  tax_enabled              boolean NOT NULL DEFAULT false,      -- D-42: off by default
  allow_negative_stock     boolean NOT NULL DEFAULT false,      -- RESERVED. R1 engine always rejects negative stock.
  block_over_credit_limit  boolean NOT NULL DEFAULT false,      -- false = warn, true = block
  backdate_window_days     int NOT NULL DEFAULT 7 CHECK (backdate_window_days >= 0),  -- 7 is ESTIMATED
  period_locked_until      date,                                -- no postings dated on/before this date
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  closed_at                timestamptz
);
CREATE TRIGGER tenant_touch BEFORE UPDATE ON tenant FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Pre-login tenant resolution (subdomain -> branding + status). SECURITY DEFINER, owned by the BYPASSRLS
-- platform role, so the app role can resolve a tenant BEFORE it knows the tenant id, without being able
-- to read the tenant table in general. Returns only public/branding fields.
CREATE FUNCTION resolve_tenant(p_subdomain text)
RETURNS TABLE (id uuid, company_name text, logo_path text, brand_color text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id, t.company_name, t.logo_path, t.brand_color, t.status
  FROM tenant t
  WHERE t.subdomain = lower(p_subdomain) AND t.status <> 'closed'
$$;
ALTER FUNCTION resolve_tenant(text) OWNER TO ezitrd_platform;
REVOKE ALL ON FUNCTION resolve_tenant(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_tenant(text) TO ezitrd_app, ezitrd_platform;

-- ---------------------------------------------------------------------------
-- tenant_setting (free-form per-tenant config; typed settings live as columns on tenant)
-- ---------------------------------------------------------------------------
CREATE TABLE tenant_setting (
  tenant_id  uuid NOT NULL REFERENCES tenant(id),
  key        text NOT NULL,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key)
);

-- ---------------------------------------------------------------------------
-- Subscription / billing (written by ezitrd_platform; tenant Admin can read)
-- ---------------------------------------------------------------------------
CREATE TABLE subscription (
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  plan_id       uuid NOT NULL REFERENCES plan(id),
  period_start  date NOT NULL,
  period_end    date NOT NULL,
  status        text NOT NULL CHECK (status IN ('pending','active','expired','cancelled')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (period_end > period_start)
);

CREATE TABLE subscription_payment (
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  subscription_id  uuid NOT NULL,
  amount           numeric(18,2) NOT NULL CHECK (amount > 0),
  currency         char(3) NOT NULL DEFAULT 'ETB',
  method           text NOT NULL CHECK (method IN ('gateway','manual')),
  gateway_ref      text,                           -- GATEWAY NOT CHOSEN
  status           text NOT NULL CHECK (status IN ('pending','paid','failed','refunded')),
  paid_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, subscription_id) REFERENCES subscription (tenant_id, id)
);
CREATE UNIQUE INDEX subscription_payment_gateway_ref ON subscription_payment (gateway_ref) WHERE gateway_ref IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Roles, permissions, users
-- ---------------------------------------------------------------------------
CREATE TABLE role (
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  code        text NOT NULL,                       -- admin, manager, storekeeper, sales, viewer, or custom
  name        text NOT NULL,
  is_system   boolean NOT NULL DEFAULT false,      -- preset roles; 'admin' can't lose permissions
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE role_permission (
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  role_id         uuid NOT NULL,
  permission_key  text NOT NULL,
  PRIMARY KEY (tenant_id, role_id, permission_key),
  FOREIGN KEY (tenant_id, role_id) REFERENCES role (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE app_user (
  tenant_id           uuid NOT NULL REFERENCES tenant(id),
  id                  uuid NOT NULL DEFAULT gen_random_uuid(),
  email               citext NOT NULL,
  full_name           text NOT NULL,
  phone               text,
  password_hash       text NOT NULL,                -- Argon2id
  role_id             uuid NOT NULL,
  is_active           boolean NOT NULL DEFAULT true,
  all_stores          boolean NOT NULL DEFAULT true,   -- false => restricted to user_store_access
  email_verified_at   timestamptz,
  must_change_password boolean NOT NULL DEFAULT false,
  totp_secret         text,
  failed_attempts     int NOT NULL DEFAULT 0,
  locked_until        timestamptz,
  last_login_at       timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, email),
  FOREIGN KEY (tenant_id, role_id) REFERENCES role (tenant_id, id)
);
CREATE TRIGGER app_user_touch BEFORE UPDATE ON app_user FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE user_session (
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL,
  refresh_hash   text NOT NULL,                     -- store a hash, never the token
  family_id      uuid NOT NULL,                     -- rotation family; reuse of an old token revokes the family
  ip             inet,
  user_agent     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  revoked_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX user_session_refresh ON user_session (tenant_id, refresh_hash);

-- ---------------------------------------------------------------------------
-- Stores
-- ---------------------------------------------------------------------------
CREATE TABLE store (
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  id                   uuid NOT NULL DEFAULT gen_random_uuid(),
  code                 text NOT NULL,
  name                 text NOT NULL,
  location             text,
  responsible_user_id  uuid,
  is_active            boolean NOT NULL DEFAULT true,
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, responsible_user_id) REFERENCES app_user (tenant_id, id)
);

CREATE TABLE user_store_access (
  tenant_id  uuid NOT NULL REFERENCES tenant(id),
  user_id    uuid NOT NULL,
  store_id   uuid NOT NULL,
  PRIMARY KEY (tenant_id, user_id, store_id),
  FOREIGN KEY (tenant_id, user_id)  REFERENCES app_user (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id) REFERENCES store (tenant_id, id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- Audit log (append-only)
-- ---------------------------------------------------------------------------
CREATE TABLE audit_log (
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  actor_user_id  uuid,                              -- NULL for system jobs
  action         text NOT NULL,                     -- 'sale.post', 'user.create', 'login.fail', ...
  entity_type    text,
  entity_id      uuid,
  before_data    jsonb,
  after_data     jsonb,
  ip             inet,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX audit_log_time   ON audit_log (tenant_id, occurred_at DESC);
CREATE INDEX audit_log_entity ON audit_log (tenant_id, entity_type, entity_id);
CREATE TRIGGER audit_log_immutable BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- Notifications and reminder rules
-- ---------------------------------------------------------------------------
CREATE TABLE reminder_rule (
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('cash_collection','payable_due','min_stock','out_of_stock','po_overdue','trial_ending')),
  params      jsonb NOT NULL DEFAULT '{}',           -- e.g. {"days_before":3}
  channels    text[] NOT NULL DEFAULT ARRAY['in_app','email'],   -- 'sms' from R1.1
  is_active   boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, kind)
);

CREATE TABLE notification (
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id      uuid,                                 -- NULL = visible to everyone with the related permission
  kind         text NOT NULL,
  severity     text NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warning','critical')),
  title        text NOT NULL,
  body         text,
  entity_type  text,
  entity_id    uuid,
  dedupe_key   text,                                 -- prevents the nightly job from re-creating the same alert
  is_read      boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX notification_dedupe ON notification (tenant_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX notification_unread ON notification (tenant_id, user_id, is_read, created_at DESC);

-- ---------------------------------------------------------------------------
-- Gapless document numbering (needed for e-invoice later). Row lock inside the posting transaction
-- serialises numbering per document type per tenant; a rolled-back transaction releases its number.
-- ---------------------------------------------------------------------------
CREATE TABLE document_sequence (
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  doc_type    text NOT NULL,                         -- PO, PUR, SAL, TRF, ADJ, PAY, PRT, SRT, BAT
  prefix      text NOT NULL,
  next_value  bigint NOT NULL DEFAULT 1,
  padding     int NOT NULL DEFAULT 4,
  PRIMARY KEY (tenant_id, doc_type)
);

CREATE FUNCTION next_doc_number(p_type text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_tenant uuid := current_tenant_id();
  v_prefix text;
  v_n      bigint;
  v_pad    int;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'next_doc_number: no tenant context';
  END IF;
  UPDATE document_sequence
     SET next_value = next_value + 1
   WHERE tenant_id = v_tenant AND doc_type = p_type
  RETURNING prefix, next_value - 1, padding INTO v_prefix, v_n, v_pad;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'next_doc_number: no sequence for type % (provision tenant defaults first)', p_type;
  END IF;
  RETURN v_prefix || '-' || lpad(v_n::text, v_pad, '0');
END $$;
