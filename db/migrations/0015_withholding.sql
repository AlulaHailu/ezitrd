-- 0015_withholding.sql  (run as ezitrd_migrator)
-- Withholding tax receipts (Q12 answered by the owner 2026-11-24, D-123). Withholding is not a line tax: the payer
-- keeps a percentage of the amount before VAT and gives a withholding receipt instead of that cash.
--   in  = a customer withheld from us: the receipt settles part of the sale; we claim it from the government.
--   out = we withheld from a vendor: the receipt settles part of the purchase; we owe it to the government.
-- A receipt is stored as a payment with method 'withholding' (receipt number in `reference`), allocated to exactly
-- one document, so balances, statements, aging and void need no special cases. The base and the rate are copied
-- at recording time. Rates come from the tenant's tax_rate rows (kind 'withholding'); nothing is hardcoded.
SET ROLE ezitrd_migrator;

ALTER TABLE payment DROP CONSTRAINT payment_method_check;
ALTER TABLE payment ADD CONSTRAINT payment_method_check
  CHECK (method IN ('cash','bank_transfer','mobile_money','cheque','other','withholding'));

ALTER TABLE payment ADD COLUMN withholding_base     numeric(18,2) CHECK (withholding_base >= 0);
ALTER TABLE payment ADD COLUMN withholding_rate_pct numeric(7,4)  CHECK (withholding_rate_pct >= 0);
ALTER TABLE payment ADD CONSTRAINT payment_withholding_fields
  CHECK ((method = 'withholding') = (withholding_base IS NOT NULL AND withholding_rate_pct IS NOT NULL));
ALTER TABLE payment ADD CONSTRAINT payment_withholding_receipt
  CHECK (method <> 'withholding' OR length(btrim(coalesce(reference, ''))) > 0);

-- Tenant settings (Settings -> Tax). The threshold only decides when the screens SUGGEST withholding; the
-- receipt itself is recorded as received. NULL = no suggestion. Services threshold comes with service bills.
ALTER TABLE tenant ADD COLUMN withholding_agent           boolean NOT NULL DEFAULT false;  -- we withhold from vendors
ALTER TABLE tenant ADD COLUMN withholding_goods_threshold numeric(18,2) CHECK (withholding_goods_threshold >= 0);
GRANT UPDATE (withholding_agent, withholding_goods_threshold) ON tenant TO ezitrd_app;

-- Customers that are withholding agents (companies, government bodies): the payment screen suggests a receipt.
ALTER TABLE customer ADD COLUMN withholds_tax boolean NOT NULL DEFAULT false;
