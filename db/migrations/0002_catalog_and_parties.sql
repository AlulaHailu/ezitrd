-- 0002_catalog_and_parties.sql  (run as ezitrd_migrator)
SET ROLE ezitrd_migrator;

CREATE TABLE unit_of_measure (
  tenant_id  uuid NOT NULL REFERENCES tenant(id),
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  code       text NOT NULL,                      -- pcs, kg, m, ctn
  name       text NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);

-- Unlimited-depth category tree. Cycles are prevented in the application (and by the trigger below).
CREATE TABLE category (
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  parent_id   uuid,
  name        text NOT NULL,
  sort_order  int NOT NULL DEFAULT 0,
  is_active   boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES category (tenant_id, id),
  CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE UNIQUE INDEX category_sibling_name ON category (tenant_id, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));

-- Reject moving a category under its own descendant.
CREATE FUNCTION category_no_cycle() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent_id IS NULL THEN RETURN NEW; END IF;
  IF EXISTS (
    WITH RECURSIVE up AS (
      SELECT id, parent_id FROM category WHERE tenant_id = NEW.tenant_id AND id = NEW.parent_id
      UNION ALL
      SELECT c.id, c.parent_id FROM category c JOIN up ON c.id = up.parent_id AND c.tenant_id = NEW.tenant_id
    )
    SELECT 1 FROM up WHERE id = NEW.id
  ) THEN
    RAISE EXCEPTION 'category cycle detected' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER category_cycle BEFORE INSERT OR UPDATE OF parent_id ON category
  FOR EACH ROW EXECUTE FUNCTION category_no_cycle();

-- Attribute templates. Defined on a category, INHERITED by all descendants (resolved with a recursive CTE).
CREATE TABLE attribute_definition (
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  category_id  uuid NOT NULL,
  name         text NOT NULL,                  -- Model, Screen type, Brand
  data_type    text NOT NULL CHECK (data_type IN ('text','number','select','boolean','date')),
  options      jsonb,                          -- for 'select': ["OLED","LCD","AMOLED"]
  is_required  boolean NOT NULL DEFAULT false,
  sort_order   int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES category (tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, category_id, name),
  CHECK (data_type <> 'select' OR options IS NOT NULL)
);

CREATE TABLE tax_rate (
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('vat','withholding','other')),
  name        text NOT NULL,
  rate_pct    numeric(7,4) NOT NULL CHECK (rate_pct >= 0),   -- entered by the tenant; NEVER hardcode rates
  is_active   boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name)
);

-- NOTE: no cost column. Cost is derived from batches (FIFO, landed cost).
CREATE TABLE item (
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  id                   uuid NOT NULL DEFAULT gen_random_uuid(),
  sku                  text NOT NULL,
  name                 text NOT NULL,
  description          text,
  category_id          uuid NOT NULL,
  base_uom_id          uuid NOT NULL,
  default_sale_price   numeric(18,2) NOT NULL DEFAULT 0 CHECK (default_sale_price >= 0),
  tax_rate_id          uuid,                    -- only used when tenant.tax_enabled
  barcode              text,
  image_path           text,
  is_active            boolean NOT NULL DEFAULT true,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, sku),
  FOREIGN KEY (tenant_id, category_id) REFERENCES category (tenant_id, id),
  FOREIGN KEY (tenant_id, base_uom_id) REFERENCES unit_of_measure (tenant_id, id),
  FOREIGN KEY (tenant_id, tax_rate_id) REFERENCES tax_rate (tenant_id, id)
);
CREATE INDEX item_category ON item (tenant_id, category_id);
CREATE INDEX item_name     ON item (tenant_id, lower(name));
CREATE UNIQUE INDEX item_barcode ON item (tenant_id, barcode) WHERE barcode IS NOT NULL;
CREATE TRIGGER item_touch BEFORE UPDATE ON item FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE item_attribute_value (
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  item_id        uuid NOT NULL,
  attribute_id   uuid NOT NULL,
  value_text     text,
  value_number   numeric(18,4),
  value_bool     boolean,
  value_date     date,
  PRIMARY KEY (tenant_id, item_id, attribute_id),
  FOREIGN KEY (tenant_id, item_id)      REFERENCES item (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, attribute_id) REFERENCES attribute_definition (tenant_id, id),
  CHECK (num_nonnulls(value_text, value_number, value_bool, value_date) <= 1)
);

CREATE TABLE item_uom_conversion (
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  item_id          uuid NOT NULL,
  uom_id           uuid NOT NULL,
  factor_to_base   numeric(18,6) NOT NULL CHECK (factor_to_base > 0),   -- 1 carton = 12 pcs => 12
  PRIMARY KEY (tenant_id, item_id, uom_id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, uom_id)  REFERENCES unit_of_measure (tenant_id, id)
);

CREATE TABLE item_store_reorder (
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  item_id      uuid NOT NULL,
  store_id     uuid NOT NULL,
  min_qty      numeric(18,3) NOT NULL DEFAULT 0 CHECK (min_qty >= 0),
  reorder_qty  numeric(18,3) CHECK (reorder_qty IS NULL OR reorder_qty >= 0),
  PRIMARY KEY (tenant_id, item_id, store_id),
  FOREIGN KEY (tenant_id, item_id)  REFERENCES item (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id) REFERENCES store (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE customer_group (
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  discount_pct  numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE customer_group_price (
  tenant_id  uuid NOT NULL REFERENCES tenant(id),
  group_id   uuid NOT NULL,
  item_id    uuid NOT NULL,
  price      numeric(18,2) NOT NULL CHECK (price >= 0),
  PRIMARY KEY (tenant_id, group_id, item_id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES customer_group (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, item_id)  REFERENCES item (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE vendor (
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  id                   uuid NOT NULL DEFAULT gen_random_uuid(),
  name                 text NOT NULL,
  address              text,
  specialty            text,
  contact_person       text,
  phone                text,
  email                text,
  tin                  text,
  default_currency     char(3) NOT NULL DEFAULT 'ETB',
  payment_terms_days   int NOT NULL DEFAULT 0 CHECK (payment_terms_days >= 0),
  notes                text,
  is_active            boolean NOT NULL DEFAULT true,
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX vendor_name ON vendor (tenant_id, lower(name));

CREATE TABLE customer (
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  id                   uuid NOT NULL DEFAULT gen_random_uuid(),
  customer_type        text NOT NULL DEFAULT 'wholesale' CHECK (customer_type IN ('wholesale','one_time')),
  name                 text NOT NULL,
  group_id             uuid,
  address              text,
  phone                text,
  email                text,
  tin                  text,
  notes                text,
  credit_limit         numeric(18,2) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),   -- 0 = no credit
  payment_terms_days   int NOT NULL DEFAULT 0 CHECK (payment_terms_days >= 0),
  is_active            boolean NOT NULL DEFAULT true,
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES customer_group (tenant_id, id)
);
CREATE INDEX customer_name ON customer (tenant_id, lower(name));
