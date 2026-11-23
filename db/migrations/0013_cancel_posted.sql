-- 0013_cancel_posted.sql  (run as ezitrd_migrator)
-- Cancelling a POSTED purchase, adjustment or purchase return (D-106...D-108).
-- 1. A cancel writes reversing movements with the SAME movement_type and the opposite sign, pointing at the
--    movement it reverses (reverses_movement_id). Reports can then keep "purchases in" honest: a cancelled
--    receipt nets to zero inside purchase_in instead of showing up as a return or an adjustment.
--    Normal rows keep the old sign rule; a row with the opposite sign is only allowed as a reversal.
--    (Cancelling an in-transit transfer already used transfer_in + reverses_movement_id; that stays valid.)
-- 2. Who cancelled, when and why, on every document that can be cancelled after posting. A reason is
--    required once a numbered document is cancelled; a discarded draft (no number, D-101) needs none.
SET ROLE ezitrd_migrator;

DO $$
DECLARE c text;
BEGIN
  -- the unnamed table CHECK from 0003 that ties movement_type to the sign of qty_delta
  SELECT conname INTO c FROM pg_constraint
  WHERE conrelid = 'public.stock_movement'::regclass AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%sale_out%' AND pg_get_constraintdef(oid) LIKE '%qty_delta < %';
  IF c IS NULL THEN RAISE EXCEPTION 'stock_movement sign CHECK not found'; END IF;
  EXECUTE format('ALTER TABLE stock_movement DROP CONSTRAINT %I', c);
END $$;

ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_sign CHECK (
  (movement_type IN ('purchase_in','transfer_in','sales_return_in','adjustment_in','opening') AND qty_delta > 0) OR
  (movement_type IN ('sale_out','transfer_out','purchase_return_out','adjustment_out')       AND qty_delta < 0) OR
  -- reversals of a cancelled document: same type, opposite sign
  (reverses_movement_id IS NOT NULL AND movement_type IN ('purchase_in','adjustment_in','opening','sales_return_in') AND qty_delta < 0) OR
  (reverses_movement_id IS NOT NULL AND movement_type IN ('sale_out','adjustment_out','purchase_return_out')         AND qty_delta > 0)
);

ALTER TABLE purchase         ADD COLUMN cancelled_at timestamptz, ADD COLUMN cancelled_by uuid, ADD COLUMN cancel_reason text;
ALTER TABLE purchase_return  ADD COLUMN cancelled_at timestamptz, ADD COLUMN cancelled_by uuid, ADD COLUMN cancel_reason text;
ALTER TABLE stock_adjustment ADD COLUMN cancelled_at timestamptz, ADD COLUMN cancelled_by uuid, ADD COLUMN cancel_reason text;
ALTER TABLE sale             ADD COLUMN cancelled_at timestamptz, ADD COLUMN cancelled_by uuid, ADD COLUMN cancel_reason text;
ALTER TABLE sales_return     ADD COLUMN cancelled_at timestamptz, ADD COLUMN cancelled_by uuid, ADD COLUMN cancel_reason text;

ALTER TABLE purchase         ADD CONSTRAINT purchase_cancelled_by_fk         FOREIGN KEY (tenant_id, cancelled_by) REFERENCES app_user (tenant_id, id);
ALTER TABLE purchase_return  ADD CONSTRAINT purchase_return_cancelled_by_fk  FOREIGN KEY (tenant_id, cancelled_by) REFERENCES app_user (tenant_id, id);
ALTER TABLE stock_adjustment ADD CONSTRAINT stock_adjustment_cancelled_by_fk FOREIGN KEY (tenant_id, cancelled_by) REFERENCES app_user (tenant_id, id);
ALTER TABLE sale             ADD CONSTRAINT sale_cancelled_by_fk             FOREIGN KEY (tenant_id, cancelled_by) REFERENCES app_user (tenant_id, id);
ALTER TABLE sales_return     ADD CONSTRAINT sales_return_cancelled_by_fk     FOREIGN KEY (tenant_id, cancelled_by) REFERENCES app_user (tenant_id, id);

ALTER TABLE purchase         ADD CONSTRAINT purchase_cancel_reason
  CHECK (status <> 'cancelled' OR number IS NULL OR length(btrim(cancel_reason)) > 0);
ALTER TABLE purchase_return  ADD CONSTRAINT purchase_return_cancel_reason
  CHECK (status <> 'cancelled' OR number IS NULL OR length(btrim(cancel_reason)) > 0);
ALTER TABLE stock_adjustment ADD CONSTRAINT stock_adjustment_cancel_reason
  CHECK (status <> 'cancelled' OR number IS NULL OR length(btrim(cancel_reason)) > 0);
ALTER TABLE sale             ADD CONSTRAINT sale_cancel_reason
  CHECK (status <> 'cancelled' OR number IS NULL OR length(btrim(cancel_reason)) > 0);
ALTER TABLE sales_return     ADD CONSTRAINT sales_return_cancel_reason
  CHECK (status <> 'cancelled' OR number IS NULL OR length(btrim(cancel_reason)) > 0);
