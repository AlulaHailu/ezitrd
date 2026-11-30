-- 0020_self_signup.sql  (run as ezitrd_migrator)
-- Self-signup from the ezitrd.com landing page (D-17, owner 2026-11-30 -> D-147).
--
--   1. pending_signup holds the request until the emailed link is confirmed. The form has no password: the new
--      Admin chooses one on the tenant's own accept-invite page after the workspace exists, so no password hash
--      is ever stored for a workspace that may never be created (password_hash dropped, it was never used).
--      New: phone, language, the chosen start (plan_code NULL = 30-day trial; otherwise a paid plan and period),
--      email_confirmed_at (a paid signup waits here, confirmed, until the payment is confirmed), created_tenant_id once
--      created. The workspace address follows the landing-page rule: starts with a letter, no "--".
--   2. plan: the launch plans and a yearly price. Prices are the owner's launch prices from the landing page
--      (owner, 2026-11-30: "Show everything as designed"). Limits stay NULL (OPEN, Q4/Q19).
SET ROLE ezitrd_migrator;

ALTER TABLE pending_signup DROP COLUMN password_hash;
ALTER TABLE pending_signup ADD COLUMN phone              text CHECK (phone IS NULL OR phone ~ '^\+251[0-9]{9}$');
ALTER TABLE pending_signup ADD COLUMN language           text NOT NULL DEFAULT 'en' CHECK (language IN ('en','am'));
ALTER TABLE pending_signup ADD COLUMN plan_code          text;
ALTER TABLE pending_signup ADD COLUMN billing_period     text CHECK (billing_period IN ('month','year'));
ALTER TABLE pending_signup ADD COLUMN email_confirmed_at timestamptz;
ALTER TABLE pending_signup ADD COLUMN created_tenant_id  uuid REFERENCES tenant(id);  -- not "tenant_id": platform-only table, no RLS
ALTER TABLE pending_signup ADD CONSTRAINT pending_signup_plan_period
  CHECK ((plan_code IS NULL) = (billing_period IS NULL));
ALTER TABLE pending_signup ADD CONSTRAINT pending_signup_subdomain_rule
  CHECK (subdomain ~ '^[a-z][a-z0-9-]{1,28}[a-z0-9]$' AND subdomain !~ '--');
CREATE INDEX pending_signup_email ON pending_signup (email) WHERE consumed_at IS NULL;

ALTER TABLE plan ADD COLUMN price_yearly numeric(18,2) CHECK (price_yearly >= 0);
INSERT INTO plan (code, name, price_monthly, price_yearly) VALUES
  ('starter',  'Starter',   990.00,  9900.00),
  ('business', 'Business', 2490.00, 24900.00)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE pending_signup ADD CONSTRAINT pending_signup_plan_fk
  FOREIGN KEY (plan_code) REFERENCES plan (code);

RESET ROLE;
