-- 0011_stock_engine.sql  (run as ezitrd_migrator)
-- Phase 3 additions found while building packages/stock-engine (docs/04-stock-engine.md):
--   1. line_no on every document line table: stable line order for display and for allocation ties
--      ("ties: lowest line order", docs/04). Lines are ordered by (line_no, id).
--   2. purchase_additional_cost_line: per-line amounts for allocation_method = 'manual' (D-93).
--   3. purchase_return_line.credit_amount may be NULL = "use the default" (goods price, D-94).
--   4. idempotency_key: POST endpoints accept an Idempotency-Key header (docs/04 "Concurrency", D-95).
SET ROLE ezitrd_migrator;

-- ---------------------------------------------------------------------------
-- 1. Line order
-- ---------------------------------------------------------------------------
ALTER TABLE purchase_order_line  ADD COLUMN line_no int NOT NULL DEFAULT 0 CHECK (line_no >= 0);
ALTER TABLE purchase_line        ADD COLUMN line_no int NOT NULL DEFAULT 0 CHECK (line_no >= 0);
ALTER TABLE purchase_return_line ADD COLUMN line_no int NOT NULL DEFAULT 0 CHECK (line_no >= 0);
ALTER TABLE sale_line            ADD COLUMN line_no int NOT NULL DEFAULT 0 CHECK (line_no >= 0);
ALTER TABLE sales_return_line    ADD COLUMN line_no int NOT NULL DEFAULT 0 CHECK (line_no >= 0);
ALTER TABLE transfer_line        ADD COLUMN line_no int NOT NULL DEFAULT 0 CHECK (line_no >= 0);
ALTER TABLE adjustment_line      ADD COLUMN line_no int NOT NULL DEFAULT 0 CHECK (line_no >= 0);

-- ---------------------------------------------------------------------------
-- 2. Manual allocation of an additional cost: the user types an amount per purchase line.
--    The amounts must add up exactly to purchase_additional_cost.amount_base (checked by the engine at posting).
-- ---------------------------------------------------------------------------
CREATE TABLE purchase_additional_cost_line (
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  id                   uuid NOT NULL DEFAULT gen_random_uuid(),
  additional_cost_id   uuid NOT NULL,
  purchase_line_id     uuid NOT NULL,
  amount_base          numeric(18,2) NOT NULL CHECK (amount_base >= 0),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, additional_cost_id, purchase_line_id),
  FOREIGN KEY (tenant_id, additional_cost_id) REFERENCES purchase_additional_cost (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, purchase_line_id)   REFERENCES purchase_line (tenant_id, id) ON DELETE CASCADE
);
SELECT apply_tenant_rls('public.purchase_additional_cost_line');
GRANT SELECT, INSERT, UPDATE, DELETE ON purchase_additional_cost_line TO ezitrd_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON purchase_additional_cost_line TO ezitrd_platform;

-- ---------------------------------------------------------------------------
-- 3. NULL credit_amount on a draft purchase return line = engine fills the default at posting
--    (qty x unit_price_base of the purchase line: goods price, not landed extras).
-- ---------------------------------------------------------------------------
ALTER TABLE purchase_return_line ALTER COLUMN credit_amount DROP DEFAULT;
ALTER TABLE purchase_return_line ALTER COLUMN credit_amount DROP NOT NULL;
ALTER TABLE purchase_return_line ADD CONSTRAINT purchase_return_line_credit_nonneg
  CHECK (credit_amount IS NULL OR credit_amount >= 0);

-- ---------------------------------------------------------------------------
-- 4. Idempotency keys. The row is inserted in the SAME transaction as the operation it protects, so a failed
--    operation leaves no key behind, and a concurrent duplicate waits on the unique index, then replays the
--    stored response. Rows older than 24 h may be purged by a job (not built yet).
-- ---------------------------------------------------------------------------
CREATE TABLE idempotency_key (
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL,
  key             text NOT NULL CHECK (length(key) BETWEEN 8 AND 200),
  method          text NOT NULL,
  path            text NOT NULL,
  request_hash    text NOT NULL,                 -- sha256 of method + path + body; same key, other body => 422
  status_code     int NOT NULL,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, user_id, key),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id)
);
CREATE INDEX idempotency_key_age ON idempotency_key (tenant_id, created_at);
SELECT apply_tenant_rls('public.idempotency_key');
GRANT SELECT, INSERT ON idempotency_key TO ezitrd_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON idempotency_key TO ezitrd_platform;
