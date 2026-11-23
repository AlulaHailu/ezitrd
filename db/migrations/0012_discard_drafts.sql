-- 0012_discard_drafts.sql  (run as ezitrd_migrator)
-- A draft that is thrown away ("discard") becomes status = 'cancelled' (documents are never deleted: no DELETE
-- grant). A discarded draft never received a number, so "number required unless draft" becomes
-- "number required once posted". Numbers are still given only at posting (gapless, e-invoice readiness);
-- a POSTED document that is later cancelled keeps its number, because cancelling never clears it. D-101.
SET ROLE ezitrd_migrator;

ALTER TABLE purchase         DROP CONSTRAINT purchase_number_when_posted;
ALTER TABLE purchase_return  DROP CONSTRAINT purchase_return_number_when_posted;
ALTER TABLE sale             DROP CONSTRAINT sale_number_when_posted;
ALTER TABLE sales_return     DROP CONSTRAINT sales_return_number_when_posted;
ALTER TABLE stock_adjustment DROP CONSTRAINT stock_adjustment_number_when_posted;

ALTER TABLE purchase         ADD CONSTRAINT purchase_number_when_posted
  CHECK (status <> 'posted' OR number IS NOT NULL);
ALTER TABLE purchase_return  ADD CONSTRAINT purchase_return_number_when_posted
  CHECK (status <> 'posted' OR number IS NOT NULL);
ALTER TABLE sale             ADD CONSTRAINT sale_number_when_posted
  CHECK (status <> 'posted' OR number IS NOT NULL);
ALTER TABLE sales_return     ADD CONSTRAINT sales_return_number_when_posted
  CHECK (status <> 'posted' OR number IS NOT NULL);
ALTER TABLE stock_adjustment ADD CONSTRAINT stock_adjustment_number_when_posted
  CHECK (status <> 'posted' OR number IS NOT NULL);

-- A document that has a number can never lose it (protects the gapless series once e-invoicing starts).
CREATE OR REPLACE FUNCTION keep_doc_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS NOT NULL AND NEW.number IS DISTINCT FROM OLD.number THEN
    RAISE EXCEPTION 'document number cannot be changed once given (%.%)', TG_TABLE_NAME, OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER purchase_keep_number         BEFORE UPDATE OF number ON purchase         FOR EACH ROW EXECUTE FUNCTION keep_doc_number();
CREATE TRIGGER purchase_return_keep_number  BEFORE UPDATE OF number ON purchase_return  FOR EACH ROW EXECUTE FUNCTION keep_doc_number();
CREATE TRIGGER sale_keep_number             BEFORE UPDATE OF number ON sale             FOR EACH ROW EXECUTE FUNCTION keep_doc_number();
CREATE TRIGGER sales_return_keep_number     BEFORE UPDATE OF number ON sales_return     FOR EACH ROW EXECUTE FUNCTION keep_doc_number();
CREATE TRIGGER stock_adjustment_keep_number BEFORE UPDATE OF number ON stock_adjustment FOR EACH ROW EXECUTE FUNCTION keep_doc_number();


