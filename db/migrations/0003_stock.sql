-- 0003_stock.sql  (run as ezitrd_migrator)
-- Inventory core. ONLY packages/stock-engine may write batch, stock_movement, stock_balance.
SET ROLE ezitrd_migrator;

-- A batch is one receipt of one item into one store at one unit cost (landed). Immutable.
-- Remaining quantity is NOT stored here; it lives in stock_balance.
CREATE TABLE batch (
  tenant_id         uuid NOT NULL REFERENCES tenant(id),
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  batch_no          text NOT NULL,                       -- B-0104, child: B-0104-1
  item_id           uuid NOT NULL,
  store_id          uuid NOT NULL,                       -- store where this batch was created
  source_type       text NOT NULL CHECK (source_type IN ('purchase','transfer','sales_return','adjustment','opening')),
  source_id         uuid,                                -- the purchase / transfer / return / adjustment doc id
  parent_batch_id   uuid,                                -- set for transfer/return children
  received_date     date NOT NULL,                       -- FIFO key. Children KEEP the original date (D-33, D-34)
  qty_received      numeric(18,3) NOT NULL CHECK (qty_received > 0),
  unit_cost         numeric(18,4) NOT NULL CHECK (unit_cost >= 0),   -- landed cost, base currency
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, batch_no),
  FOREIGN KEY (tenant_id, item_id)         REFERENCES item  (tenant_id, id),
  FOREIGN KEY (tenant_id, store_id)        REFERENCES store (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_batch_id) REFERENCES batch (tenant_id, id)
);
CREATE INDEX batch_fifo ON batch (tenant_id, item_id, received_date, created_at, id);
CREATE TRIGGER batch_immutable BEFORE UPDATE OR DELETE ON batch
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Append-only ledger. Every stock change is a row here. Corrections = new reversing rows.
CREATE TABLE stock_movement (
  tenant_id              uuid NOT NULL REFERENCES tenant(id),
  id                     uuid NOT NULL DEFAULT gen_random_uuid(),
  movement_date          date NOT NULL,                  -- business date (backdating rules apply)
  recorded_at            timestamptz NOT NULL DEFAULT now(),
  movement_type          text NOT NULL CHECK (movement_type IN (
                           'purchase_in','sale_out','transfer_out','transfer_in',
                           'sales_return_in','purchase_return_out','adjustment_in','adjustment_out','opening')),
  item_id                uuid NOT NULL,
  store_id               uuid NOT NULL,
  batch_id               uuid NOT NULL,
  qty_delta              numeric(18,3) NOT NULL CHECK (qty_delta <> 0),   -- + in, - out
  unit_cost              numeric(18,4) NOT NULL,
  doc_type               text NOT NULL,                  -- 'purchase','sale','transfer','adjustment','purchase_return','sales_return'
  doc_id                 uuid NOT NULL,
  doc_line_id            uuid,
  reverses_movement_id   uuid,
  created_by             uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id)  REFERENCES item  (tenant_id, id),
  FOREIGN KEY (tenant_id, store_id) REFERENCES store (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES batch (tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_movement_id) REFERENCES stock_movement (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app_user (tenant_id, id),
  CHECK (
    (movement_type IN ('purchase_in','transfer_in','sales_return_in','adjustment_in','opening') AND qty_delta > 0) OR
    (movement_type IN ('sale_out','transfer_out','purchase_return_out','adjustment_out')       AND qty_delta < 0)
  )
);
CREATE INDEX stock_movement_item  ON stock_movement (tenant_id, item_id, store_id, movement_date);
CREATE INDEX stock_movement_doc   ON stock_movement (tenant_id, doc_type, doc_id);
CREATE INDEX stock_movement_batch ON stock_movement (tenant_id, batch_id);
CREATE TRIGGER stock_movement_immutable BEFORE UPDATE OR DELETE ON stock_movement
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Current quantity per batch per store. Maintained by the engine in the same transaction as the movement.
-- The CHECK is the last line of defence against negative stock (D-35).
CREATE TABLE stock_balance (
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  store_id      uuid NOT NULL,
  batch_id      uuid NOT NULL,
  item_id       uuid NOT NULL,                           -- denormalised for fast "stock by item" queries
  qty_on_hand   numeric(18,3) NOT NULL CHECK (qty_on_hand >= 0),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, store_id, batch_id),
  FOREIGN KEY (tenant_id, store_id) REFERENCES store (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES batch (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id)  REFERENCES item  (tenant_id, id)
);
CREATE INDEX stock_balance_item ON stock_balance (tenant_id, item_id, store_id);

-- Reconciliation view: balance must equal the sum of movements. Tests and a nightly job must find ZERO rows.
CREATE VIEW v_stock_balance_mismatch WITH (security_invoker = true) AS
SELECT m.tenant_id, m.store_id, m.batch_id,
       m.sum_delta, COALESCE(b.qty_on_hand, 0) AS qty_on_hand
FROM (
  SELECT tenant_id, store_id, batch_id, sum(qty_delta) AS sum_delta
  FROM stock_movement GROUP BY tenant_id, store_id, batch_id
) m
LEFT JOIN stock_balance b USING (tenant_id, store_id, batch_id)
WHERE m.sum_delta <> COALESCE(b.qty_on_hand, 0);

-- Transfers. Stock leaves the source store at dispatch and enters the destination at receipt.
CREATE TABLE transfer (
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  number           text NOT NULL,
  from_store_id    uuid NOT NULL,
  to_store_id      uuid NOT NULL,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','in_transit','received','cancelled')),
  transfer_date    date NOT NULL,
  received_date    date,
  extra_cost       numeric(18,2) NOT NULL DEFAULT 0 CHECK (extra_cost >= 0),   -- allocated per unit by quantity (see 04-stock-engine)
  extra_cost_note  text,
  note             text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, from_store_id) REFERENCES store (tenant_id, id),
  FOREIGN KEY (tenant_id, to_store_id)   REFERENCES store (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by)    REFERENCES app_user (tenant_id, id),
  CHECK (from_store_id <> to_store_id)
);

CREATE TABLE transfer_line (
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  transfer_id  uuid NOT NULL,
  item_id      uuid NOT NULL,
  qty          numeric(18,3) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, transfer_id) REFERENCES transfer (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, item_id)     REFERENCES item (tenant_id, id)
);

-- Which source batches a line consumed at dispatch, and the child batch created at receipt.
CREATE TABLE transfer_line_batch (
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  id                 uuid NOT NULL DEFAULT gen_random_uuid(),
  transfer_line_id   uuid NOT NULL,
  source_batch_id    uuid NOT NULL,
  qty                numeric(18,3) NOT NULL CHECK (qty > 0),
  source_unit_cost   numeric(18,4) NOT NULL,
  transfer_unit_cost numeric(18,4) NOT NULL DEFAULT 0,
  dest_batch_id      uuid,                                   -- set at receipt
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, transfer_line_id) REFERENCES transfer_line (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, source_batch_id)  REFERENCES batch (tenant_id, id),
  FOREIGN KEY (tenant_id, dest_batch_id)    REFERENCES batch (tenant_id, id)
);

-- Stock adjustments (count differences, damage, loss, expiry, opening balances).
CREATE TABLE stock_adjustment (
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  number          text,                              -- assigned at posting (gapless); NULL while draft
  store_id        uuid NOT NULL,
  adjustment_date date NOT NULL,
  reason          text NOT NULL CHECK (reason IN ('count','damage','loss','expiry','opening','other')),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','cancelled')),
  note            text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, store_id)   REFERENCES store (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app_user (tenant_id, id)
);

CREATE TABLE adjustment_line (
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  adjustment_id  uuid NOT NULL,
  item_id        uuid NOT NULL,
  batch_id       uuid,                               -- required for decreases; NULL for increases (new batch is created)
  qty_delta      numeric(18,3) NOT NULL CHECK (qty_delta <> 0),
  unit_cost      numeric(18,4),                      -- required for increases / opening
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, adjustment_id) REFERENCES stock_adjustment (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, item_id)       REFERENCES item (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id)      REFERENCES batch (tenant_id, id),
  CHECK (qty_delta < 0 OR unit_cost IS NOT NULL)
);

ALTER TABLE stock_adjustment ADD CONSTRAINT stock_adjustment_number_when_posted
  CHECK (status = 'draft' OR number IS NOT NULL);
