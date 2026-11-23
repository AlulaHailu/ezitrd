-- 0004_trade_documents.sql  (run as ezitrd_migrator)
-- Purchase orders, purchases (receipts), purchase returns, sales, sales returns.
-- Posted documents are never deleted; they are cancelled/reversed. Totals are stored (denormalised) and
-- computed by the application inside the posting transaction.
SET ROLE ezitrd_migrator;

-- ---------------------------------------------------------------------------
-- Purchase orders (NO stock or financial effect)
-- ---------------------------------------------------------------------------
CREATE TABLE purchase_order (
  tenant_id                uuid NOT NULL REFERENCES tenant(id),
  id                       uuid NOT NULL DEFAULT gen_random_uuid(),
  number                   text NOT NULL,
  vendor_id                uuid NOT NULL,
  deliver_to_store_id      uuid,
  order_date               date NOT NULL,
  expected_delivery_date   date,
  status                   text NOT NULL DEFAULT 'draft'
                             CHECK (status IN ('draft','sent','partially_received','received','closed','cancelled')),   -- 'closed' = remaining quantity closed short (mockup: "Close remaining short")
  currency                 char(3) NOT NULL DEFAULT 'ETB',
  exchange_rate            numeric(18,6) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),   -- base per 1 foreign unit
  note                     text,
  created_by               uuid,
  created_at               timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, vendor_id)           REFERENCES vendor (tenant_id, id),
  FOREIGN KEY (tenant_id, deliver_to_store_id) REFERENCES store (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by)          REFERENCES app_user (tenant_id, id)
);

CREATE TABLE purchase_order_line (
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id      uuid NOT NULL,
  item_id       uuid NOT NULL,
  qty_ordered   numeric(18,3) NOT NULL CHECK (qty_ordered > 0),
  qty_received  numeric(18,3) NOT NULL DEFAULT 0 CHECK (qty_received >= 0),   -- maintained when purchases post
  unit_price    numeric(18,4) NOT NULL CHECK (unit_price >= 0),               -- in the order's currency
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES purchase_order (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, item_id)  REFERENCES item (tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- Purchases (goods receipts). Posting creates one batch per line.
-- ---------------------------------------------------------------------------
CREATE TABLE purchase (
  tenant_id               uuid NOT NULL REFERENCES tenant(id),
  id                      uuid NOT NULL DEFAULT gen_random_uuid(),
  number                  text,                      -- assigned at posting; NULL while draft
  order_id                uuid,
  vendor_id               uuid NOT NULL,
  store_id                uuid NOT NULL,
  purchase_date           date NOT NULL,
  due_date                date,
  vendor_invoice_no       text,
  currency                char(3) NOT NULL DEFAULT 'ETB',
  exchange_rate           numeric(18,6) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  goods_total             numeric(18,2) NOT NULL DEFAULT 0,      -- base currency, sum of line_total_base
  additional_cost_total   numeric(18,2) NOT NULL DEFAULT 0,      -- all extra costs
  vendor_payable_total    numeric(18,2) NOT NULL DEFAULT 0,      -- goods_total + extra costs flagged payable_to_vendor + tax
  tax_total               numeric(18,2) NOT NULL DEFAULT 0,
  paid_total              numeric(18,2) NOT NULL DEFAULT 0,
  payment_status          text NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','partial','paid')),
  status                  text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','cancelled')),
  posted_at               timestamptz,
  note                    text,
  created_by              uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, order_id)   REFERENCES purchase_order (tenant_id, id),
  FOREIGN KEY (tenant_id, vendor_id)  REFERENCES vendor (tenant_id, id),
  FOREIGN KEY (tenant_id, store_id)   REFERENCES store (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app_user (tenant_id, id),
  CHECK (paid_total >= 0)
);
CREATE INDEX purchase_vendor ON purchase (tenant_id, vendor_id, purchase_date DESC);
CREATE INDEX purchase_due    ON purchase (tenant_id, due_date) WHERE payment_status <> 'paid' AND status = 'posted';

CREATE TABLE purchase_line (
  tenant_id                   uuid NOT NULL REFERENCES tenant(id),
  id                          uuid NOT NULL DEFAULT gen_random_uuid(),
  purchase_id                 uuid NOT NULL,
  order_line_id               uuid,
  item_id                     uuid NOT NULL,
  qty                         numeric(18,3) NOT NULL CHECK (qty > 0),
  unit_price                  numeric(18,4) NOT NULL CHECK (unit_price >= 0),   -- foreign/document currency
  unit_price_base             numeric(18,4) NOT NULL CHECK (unit_price_base >= 0),
  line_total_base             numeric(18,2) NOT NULL,
  allocated_additional_cost   numeric(18,2) NOT NULL DEFAULT 0,
  landed_unit_cost            numeric(18,4),                                    -- set at posting
  batch_id                    uuid,                                             -- set at posting
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, purchase_id)   REFERENCES purchase (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, order_line_id) REFERENCES purchase_order_line (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id)       REFERENCES item (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id)      REFERENCES batch (tenant_id, id)
);

CREATE TABLE purchase_additional_cost (
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  id                   uuid NOT NULL DEFAULT gen_random_uuid(),
  purchase_id          uuid NOT NULL,
  kind                 text NOT NULL CHECK (kind IN ('freight','customs','clearing','insurance','other')),
  description          text,
  amount_base          numeric(18,2) NOT NULL CHECK (amount_base >= 0),   -- extra costs are entered in base currency
  allocation_method    text NOT NULL DEFAULT 'by_value' CHECK (allocation_method IN ('by_value','by_qty','manual')),
  payable_to_vendor    boolean NOT NULL DEFAULT false,   -- false = paid to a third party (forwarder, customs), does not raise vendor payable
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, purchase_id) REFERENCES purchase (tenant_id, id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- Purchase returns (goods back to vendor)
-- ---------------------------------------------------------------------------
CREATE TABLE purchase_return (
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  number        text,                                -- assigned at posting; NULL while draft
  purchase_id   uuid,
  vendor_id     uuid NOT NULL,
  store_id      uuid NOT NULL,
  return_date   date NOT NULL,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','cancelled')),
  credit_total  numeric(18,2) NOT NULL DEFAULT 0,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, purchase_id) REFERENCES purchase (tenant_id, id),
  FOREIGN KEY (tenant_id, vendor_id)   REFERENCES vendor (tenant_id, id),
  FOREIGN KEY (tenant_id, store_id)    REFERENCES store (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by)  REFERENCES app_user (tenant_id, id)
);

CREATE TABLE purchase_return_line (
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  id                 uuid NOT NULL DEFAULT gen_random_uuid(),
  return_id          uuid NOT NULL,
  purchase_line_id   uuid,
  item_id            uuid NOT NULL,
  batch_id           uuid NOT NULL,
  qty                numeric(18,3) NOT NULL CHECK (qty > 0),
  unit_cost          numeric(18,4) NOT NULL,
  credit_amount      numeric(18,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, return_id)         REFERENCES purchase_return (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, purchase_line_id)  REFERENCES purchase_line (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id)           REFERENCES item (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id)          REFERENCES batch (tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- Sales
-- ---------------------------------------------------------------------------
CREATE TABLE sale (
  tenant_id         uuid NOT NULL REFERENCES tenant(id),
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  number            text,                           -- assigned AT POSTING via next_doc_number() => gapless (e-invoice readiness); NULL while draft
  customer_id       uuid NOT NULL,
  store_id          uuid NOT NULL,
  sale_date         date NOT NULL,
  payment_type      text NOT NULL CHECK (payment_type IN ('cash','credit')),
  due_date          date,
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','cancelled')),
  subtotal          numeric(18,2) NOT NULL DEFAULT 0,
  discount_total    numeric(18,2) NOT NULL DEFAULT 0,
  tax_total         numeric(18,2) NOT NULL DEFAULT 0,
  grand_total       numeric(18,2) NOT NULL DEFAULT 0,
  paid_total        numeric(18,2) NOT NULL DEFAULT 0 CHECK (paid_total >= 0),
  cogs_total        numeric(18,2) NOT NULL DEFAULT 0,
  payment_status    text NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','partial','paid')),
  posted_at         timestamptz,
  -- e-invoice hooks (deferred; see D-43). Nullable on purpose.
  irn               text,
  qr_payload        text,
  einvoice_status   text CHECK (einvoice_status IS NULL OR einvoice_status IN ('pending','registered','rejected','cancelled')),
  note              text,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  FOREIGN KEY (tenant_id, store_id)    REFERENCES store (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by)  REFERENCES app_user (tenant_id, id),
  CHECK (payment_type = 'cash' OR due_date IS NOT NULL OR status = 'draft')
);
CREATE INDEX sale_customer ON sale (tenant_id, customer_id, sale_date DESC);
CREATE INDEX sale_date     ON sale (tenant_id, sale_date DESC);
CREATE INDEX sale_due      ON sale (tenant_id, due_date) WHERE payment_status <> 'paid' AND status = 'posted';

CREATE TABLE sale_line (
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  sale_id         uuid NOT NULL,
  item_id         uuid NOT NULL,
  qty             numeric(18,3) NOT NULL CHECK (qty > 0),
  unit_price      numeric(18,2) NOT NULL CHECK (unit_price >= 0),
  discount_pct    numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  line_total      numeric(18,2) NOT NULL,
  cogs            numeric(18,2) NOT NULL DEFAULT 0,       -- set at posting from consumed batches
  tax_rate_id     uuid,
  tax_amount      numeric(18,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sale_id)     REFERENCES sale (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, item_id)     REFERENCES item (tenant_id, id),
  FOREIGN KEY (tenant_id, tax_rate_id) REFERENCES tax_rate (tenant_id, id)
);
CREATE INDEX sale_line_item ON sale_line (tenant_id, item_id);

-- Which batches each sale line consumed (FIFO result). This is the COGS audit trail.
CREATE TABLE sale_line_batch (
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  sale_line_id   uuid NOT NULL,
  batch_id       uuid NOT NULL,
  qty            numeric(18,3) NOT NULL CHECK (qty > 0),
  unit_cost      numeric(18,4) NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sale_line_id) REFERENCES sale_line (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, batch_id)     REFERENCES batch (tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- Sales returns
-- ---------------------------------------------------------------------------
CREATE TABLE sales_return (
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  number        text,                                -- assigned at posting; NULL while draft
  sale_id       uuid,
  customer_id   uuid NOT NULL,
  store_id      uuid NOT NULL,
  return_date   date NOT NULL,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','cancelled')),
  credit_total  numeric(18,2) NOT NULL DEFAULT 0,
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, sale_id)     REFERENCES sale (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  FOREIGN KEY (tenant_id, store_id)    REFERENCES store (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by)  REFERENCES app_user (tenant_id, id)
);

CREATE TABLE sales_return_line (
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  return_id       uuid NOT NULL,
  sale_line_id    uuid,
  item_id         uuid NOT NULL,
  qty             numeric(18,3) NOT NULL CHECK (qty > 0),
  unit_price      numeric(18,2) NOT NULL,
  restock         boolean NOT NULL DEFAULT true,     -- false = damaged, written off instead of restocked
  new_batch_id    uuid,                              -- child batch at the ORIGINAL batch cost (D-34)
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, return_id)    REFERENCES sales_return (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, sale_line_id) REFERENCES sale_line (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id)      REFERENCES item (tenant_id, id),
  FOREIGN KEY (tenant_id, new_batch_id) REFERENCES batch (tenant_id, id)
);

-- A document must have its number once it is no longer a draft.
ALTER TABLE purchase        ADD CONSTRAINT purchase_number_when_posted        CHECK (status = 'draft' OR number IS NOT NULL);
ALTER TABLE purchase_return ADD CONSTRAINT purchase_return_number_when_posted CHECK (status = 'draft' OR number IS NOT NULL);
ALTER TABLE sale            ADD CONSTRAINT sale_number_when_posted            CHECK (status = 'draft' OR number IS NOT NULL);
ALTER TABLE sales_return    ADD CONSTRAINT sales_return_number_when_posted    CHECK (status = 'draft' OR number IS NOT NULL);
