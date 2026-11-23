-- 0005_payments_and_tax.sql  (run as ezitrd_migrator)
SET ROLE ezitrd_migrator;

-- A payment is its own object. direction 'in' = received from a customer, 'out' = paid to a vendor.
-- Allocations tie it to documents; amount not allocated stays "on account".
CREATE TABLE payment (
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  number        text NOT NULL,
  direction     text NOT NULL CHECK (direction IN ('in','out')),
  customer_id   uuid,
  vendor_id     uuid,
  payment_date  date NOT NULL,
  amount        numeric(18,2) NOT NULL CHECK (amount > 0),
  method        text NOT NULL CHECK (method IN ('cash','bank_transfer','mobile_money','cheque','other')),
  reference     text,
  status        text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','void')),
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  FOREIGN KEY (tenant_id, vendor_id)   REFERENCES vendor (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by)  REFERENCES app_user (tenant_id, id),
  CHECK (
    (direction = 'in'  AND customer_id IS NOT NULL AND vendor_id IS NULL) OR
    (direction = 'out' AND vendor_id   IS NOT NULL AND customer_id IS NULL)
  )
);
CREATE INDEX payment_customer ON payment (tenant_id, customer_id, payment_date DESC) WHERE customer_id IS NOT NULL;
CREATE INDEX payment_vendor   ON payment (tenant_id, vendor_id, payment_date DESC)   WHERE vendor_id IS NOT NULL;

CREATE TABLE payment_allocation (
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  id                   uuid NOT NULL DEFAULT gen_random_uuid(),
  payment_id           uuid NOT NULL,
  sale_id              uuid,
  purchase_id          uuid,
  sales_return_id      uuid,                         -- credit applied against a sale (return credit)
  purchase_return_id   uuid,
  amount               numeric(18,2) NOT NULL CHECK (amount > 0),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_id)         REFERENCES payment (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, sale_id)            REFERENCES sale (tenant_id, id),
  FOREIGN KEY (tenant_id, purchase_id)        REFERENCES purchase (tenant_id, id),
  FOREIGN KEY (tenant_id, sales_return_id)    REFERENCES sales_return (tenant_id, id),
  FOREIGN KEY (tenant_id, purchase_return_id) REFERENCES purchase_return (tenant_id, id),
  CHECK (num_nonnulls(sale_id, purchase_id, sales_return_id, purchase_return_id) = 1)
);
CREATE INDEX payment_allocation_sale     ON payment_allocation (tenant_id, sale_id)     WHERE sale_id IS NOT NULL;
CREATE INDEX payment_allocation_purchase ON payment_allocation (tenant_id, purchase_id) WHERE purchase_id IS NOT NULL;

-- Tax lines per document. Only written when tenant.tax_enabled = true. Rate is COPIED at posting time
-- so later rate edits never change history.
CREATE TABLE document_tax_line (
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  doc_type      text NOT NULL CHECK (doc_type IN ('sale','purchase','sales_return','purchase_return')),
  doc_id        uuid NOT NULL,
  tax_rate_id   uuid,
  kind          text NOT NULL CHECK (kind IN ('vat','withholding','other')),
  rate_pct      numeric(7,4) NOT NULL,
  base_amount   numeric(18,2) NOT NULL,
  tax_amount    numeric(18,2) NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, tax_rate_id) REFERENCES tax_rate (tenant_id, id)
);
CREATE INDEX document_tax_line_doc ON document_tax_line (tenant_id, doc_type, doc_id);
