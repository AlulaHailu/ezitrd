-- 0017_purchase_return_tax.sql  (run as ezitrd_migrator)
-- D-125: a return to the vendor carries the VAT of the purchase its batch came from, like a sales return mirrors
-- its sale. credit_total = subtotal (goods credit) + tax_total. The rate is the one COPIED on that purchase
-- (document_tax_line), so later rate edits or turning tax off do not change it. Tax lines are written to
-- document_tax_line with doc_type 'purchase_return' (already allowed since 0005).
SET ROLE ezitrd_migrator;

ALTER TABLE purchase_return ADD COLUMN subtotal  numeric(18,2) NOT NULL DEFAULT 0 CHECK (subtotal >= 0);
ALTER TABLE purchase_return ADD COLUMN tax_total numeric(18,2) NOT NULL DEFAULT 0 CHECK (tax_total >= 0);

-- Returns posted before this migration had no tax: their whole credit is goods. The migrator has NOBYPASSRLS and
-- RLS is forced, so the backfill runs as ezitrd_platform (BYPASSRLS; the migrator is a member) to reach all tenants.
SET ROLE ezitrd_platform;
UPDATE purchase_return SET subtotal = credit_total WHERE subtotal <> credit_total;
SET ROLE ezitrd_migrator;

ALTER TABLE purchase_return ADD CONSTRAINT purchase_return_credit_is_subtotal_plus_tax
  CHECK (credit_total = subtotal + tax_total);

ALTER TABLE purchase_return_line ADD COLUMN tax_rate_id uuid;
ALTER TABLE purchase_return_line ADD COLUMN tax_amount  numeric(18,2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0);
ALTER TABLE purchase_return_line ADD CONSTRAINT purchase_return_line_tax_rate_fk
  FOREIGN KEY (tenant_id, tax_rate_id) REFERENCES tax_rate (tenant_id, id);
