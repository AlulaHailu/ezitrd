-- 0014_selling_and_money.sql  (run as ezitrd_migrator)
-- Phase 4 (selling & money) additions found while building the engine (docs/04, D-111...D-118):
--   1. Return credits applied to their source document: sale.credited_total / purchase.credited_total and
--      sales_return.applied_total / purchase_return.applied_total. Credit beyond what the document still owes
--      stays "on account" (credit_total - applied_total). Every document's money stays consistent:
--      paid_total + credited_total <= its total.
--   2. Sales return amounts and tax per line (same rate as the sale line, D-114).
--   3. sales_return_line_batch: which consumed sale slices a return matched (last-consumed-first) and the
--      child batch it created, so one return line can span two source batches (T8).
--   4. A posted sales return must point at a posted sale (closes Q7, D-113).
--   5. Payment void: who/when/why (D-116).
--   6. Purchase line tax (D-96, D-114).
SET ROLE ezitrd_migrator;

-- ---------------------------------------------------------------------------
-- 1. Return credits applied to documents
-- ---------------------------------------------------------------------------
ALTER TABLE sale            ADD COLUMN credited_total numeric(18,2) NOT NULL DEFAULT 0 CHECK (credited_total >= 0);
ALTER TABLE purchase        ADD COLUMN credited_total numeric(18,2) NOT NULL DEFAULT 0 CHECK (credited_total >= 0);
ALTER TABLE sales_return    ADD COLUMN applied_total  numeric(18,2) NOT NULL DEFAULT 0 CHECK (applied_total >= 0);
ALTER TABLE purchase_return ADD COLUMN applied_total  numeric(18,2) NOT NULL DEFAULT 0 CHECK (applied_total >= 0);

ALTER TABLE sale     ADD CONSTRAINT sale_settled_within_total     CHECK (paid_total + credited_total <= grand_total OR status = 'draft');
ALTER TABLE purchase ADD CONSTRAINT purchase_settled_within_total CHECK (paid_total + credited_total <= vendor_payable_total OR status = 'draft');
ALTER TABLE sales_return    ADD CONSTRAINT sales_return_applied_within_credit    CHECK (applied_total <= credit_total);
ALTER TABLE purchase_return ADD CONSTRAINT purchase_return_applied_within_credit CHECK (applied_total <= credit_total);

-- ---------------------------------------------------------------------------
-- 2. Sales return amounts (credit_total = subtotal + tax_total)
-- ---------------------------------------------------------------------------
ALTER TABLE sales_return ADD COLUMN subtotal  numeric(18,2) NOT NULL DEFAULT 0;
ALTER TABLE sales_return ADD COLUMN tax_total numeric(18,2) NOT NULL DEFAULT 0;
ALTER TABLE sales_return_line ADD COLUMN discount_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100);
ALTER TABLE sales_return_line ADD COLUMN line_total   numeric(18,2) NOT NULL DEFAULT 0;
ALTER TABLE sales_return_line ADD COLUMN tax_rate_id  uuid;
ALTER TABLE sales_return_line ADD COLUMN tax_amount   numeric(18,2) NOT NULL DEFAULT 0;
ALTER TABLE sales_return_line ADD CONSTRAINT sales_return_line_tax_rate_fk
  FOREIGN KEY (tenant_id, tax_rate_id) REFERENCES tax_rate (tenant_id, id);

-- ---------------------------------------------------------------------------
-- 3. Which sale slices a return line matched, and the child batch it created (NULL when not restocked)
-- ---------------------------------------------------------------------------
CREATE TABLE sales_return_line_batch (
  tenant_id         uuid NOT NULL REFERENCES tenant(id),
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  return_line_id    uuid NOT NULL,
  source_batch_id   uuid NOT NULL,
  new_batch_id      uuid,
  qty               numeric(18,3) NOT NULL CHECK (qty > 0),
  unit_cost         numeric(18,4) NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, return_line_id)  REFERENCES sales_return_line (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, source_batch_id) REFERENCES batch (tenant_id, id),
  FOREIGN KEY (tenant_id, new_batch_id)    REFERENCES batch (tenant_id, id)
);
CREATE INDEX sales_return_line_batch_line ON sales_return_line_batch (tenant_id, return_line_id);
SELECT apply_tenant_rls('public.sales_return_line_batch');
GRANT SELECT, INSERT, UPDATE, DELETE ON sales_return_line_batch TO ezitrd_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON sales_return_line_batch TO ezitrd_platform;

-- ---------------------------------------------------------------------------
-- 4. A posted sales return is a credit note against one posted sale
-- ---------------------------------------------------------------------------
ALTER TABLE sales_return ADD CONSTRAINT sales_return_needs_sale CHECK (status <> 'posted' OR sale_id IS NOT NULL);
CREATE INDEX sales_return_sale ON sales_return (tenant_id, sale_id) WHERE sale_id IS NOT NULL;
CREATE INDEX sales_return_line_sale_line ON sales_return_line (tenant_id, sale_line_id) WHERE sale_line_id IS NOT NULL;
CREATE INDEX purchase_return_purchase ON purchase_return (tenant_id, purchase_id) WHERE purchase_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 5. Payment void
-- ---------------------------------------------------------------------------
ALTER TABLE payment ADD COLUMN voided_at   timestamptz;
ALTER TABLE payment ADD COLUMN voided_by   uuid;
ALTER TABLE payment ADD COLUMN void_reason text;
ALTER TABLE payment ADD CONSTRAINT payment_voided_by_fk FOREIGN KEY (tenant_id, voided_by) REFERENCES app_user (tenant_id, id);
ALTER TABLE payment ADD CONSTRAINT payment_void_reason CHECK (status <> 'void' OR length(btrim(void_reason)) > 0);
CREATE INDEX payment_allocation_payment ON payment_allocation (tenant_id, payment_id);

-- ---------------------------------------------------------------------------
-- 6. Purchase line tax (VAT on the goods; not part of landed cost, D-114)
-- ---------------------------------------------------------------------------
ALTER TABLE purchase_line ADD COLUMN tax_rate_id uuid;
ALTER TABLE purchase_line ADD COLUMN tax_amount  numeric(18,2) NOT NULL DEFAULT 0;
ALTER TABLE purchase_line ADD CONSTRAINT purchase_line_tax_rate_fk
  FOREIGN KEY (tenant_id, tax_rate_id) REFERENCES tax_rate (tenant_id, id);
