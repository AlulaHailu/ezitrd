# 03 — Data model

The executable truth is `db/migrations/*.sql`. This file explains the intent. If they disagree, fix whichever is wrong and update both.

## Conventions
- PostgreSQL 16, one shared schema (`public`), multi-tenant by `tenant_id` + forced RLS.
- Every tenant table: `tenant_id uuid NOT NULL`, `PRIMARY KEY (tenant_id, id)`, uuid ids (`gen_random_uuid()`).
- **Composite foreign keys** `(tenant_id, parent_id) → parent(tenant_id, id)` everywhere. PostgreSQL's internal foreign-key checks bypass RLS, so without this a row in tenant A could point at a row in tenant B. The smoke test proves the composite FK stops it.
- Money `numeric(18,2)`; quantity `numeric(18,3)`; unit cost `numeric(18,4)`; rates `numeric(7,4)`; exchange rate `numeric(18,6)`.
- Dates: business dates are `date`; event times are `timestamptz` (UTC); tenant timezone default `Africa/Addis_Ababa`. Ethiopian calendar is a display/entry layer only.
- Statuses are `text` + `CHECK`, not enums (easier to migrate).
- Documents have `draft → posted → cancelled`. Numbers are assigned **at posting** (`next_doc_number`) so numbering is gapless.

## Entity map

```mermaid
erDiagram
  TENANT ||--o{ APP_USER : has
  TENANT ||--o{ STORE : has
  ROLE ||--o{ APP_USER : assigned
  ROLE ||--o{ ROLE_PERMISSION : grants
  CATEGORY ||--o{ CATEGORY : parent
  CATEGORY ||--o{ ATTRIBUTE_DEFINITION : defines
  CATEGORY ||--o{ ITEM : contains
  ITEM ||--o{ ITEM_ATTRIBUTE_VALUE : has
  ITEM ||--o{ BATCH : "received as"
  STORE ||--o{ BATCH : holds
  BATCH ||--o{ STOCK_BALANCE : "qty on hand"
  BATCH ||--o{ STOCK_MOVEMENT : ledger
  VENDOR ||--o{ PURCHASE_ORDER : receives
  PURCHASE_ORDER ||--o{ PURCHASE_ORDER_LINE : has
  PURCHASE_ORDER ||--o{ PURCHASE : "delivered as"
  VENDOR ||--o{ PURCHASE : supplies
  PURCHASE ||--o{ PURCHASE_LINE : has
  PURCHASE ||--o{ PURCHASE_ADDITIONAL_COST : has
  PURCHASE_LINE ||--o| BATCH : creates
  STORE ||--o{ TRANSFER : "from/to"
  TRANSFER ||--o{ TRANSFER_LINE : has
  TRANSFER_LINE ||--o{ TRANSFER_LINE_BATCH : "consumes / creates"
  CUSTOMER ||--o{ SALE : buys
  SALE ||--o{ SALE_LINE : has
  SALE_LINE ||--o{ SALE_LINE_BATCH : "FIFO result"
  BATCH ||--o{ SALE_LINE_BATCH : consumed
  SALE ||--o{ SALES_RETURN : "returned by"
  PURCHASE ||--o{ PURCHASE_RETURN : "returned by"
  PAYMENT ||--o{ PAYMENT_ALLOCATION : allocates
  SALE ||--o{ PAYMENT_ALLOCATION : paid_by
  PURCHASE ||--o{ PAYMENT_ALLOCATION : paid_by
```

## Tables by module

**Platform (no tenant_id; app role has no or read-only access)**: `plan`, `platform_admin`, `reserved_subdomain` (D-152: workspace codes signup never uses; `tenant.subdomain` is now only an internal workspace code), `signup_attempt`, `pending_signup`, `platform_tax_default` (D-126, read-only for the app).

**Tenancy & access**: `tenant` (branding, status, trial, tax toggle, credit/backdating settings), `tenant_setting`, `subscription`, `subscription_payment`, `role`, `role_permission`, `app_user`, `user_session`, `store`, `user_store_access`, `audit_log` (append-only), `reminder_rule`, `notification`, `document_sequence`.

**Catalog & parties**: `unit_of_measure`, `category` (tree), `attribute_definition` (on category, inherited downward), `item`, `item_attribute_value`, `item_uom_conversion`, `item_store_reorder`, `tax_rate`, `customer_group`, `customer_group_price`, `vendor`, `customer`.

**Stock**: `batch` (immutable), `stock_movement` (append-only), `stock_balance`, `transfer`, `transfer_line`, `transfer_line_batch`, `stock_adjustment`, `adjustment_line`; view `v_stock_balance_mismatch`.

**Trade**: `purchase_order`(+`_line`), `purchase`(+`_line`, `purchase_additional_cost`), `purchase_return`(+`_line`), `sale`(+`_line`, `sale_line_batch`), `sales_return`(+`_line`).

**Money & tax**: `payment`, `payment_allocation`, `document_tax_line`.

## Key design points

1. **Cost lives on `batch.unit_cost`** (landed cost), never on `item`.
2. **Quantity lives in `stock_balance`** per (store, batch); `stock_movement` is the audit ledger; they must reconcile (`v_stock_balance_mismatch` returns zero rows).
3. **Item attributes**: `attribute_definition` hangs on any category. An item's attribute set = definitions of its category and all ancestors. Resolve with a recursive CTE:
```sql
WITH RECURSIVE chain AS (
  SELECT id, parent_id, 0 AS depth FROM category WHERE tenant_id = $1 AND id = $2
  UNION ALL
  SELECT c.id, c.parent_id, chain.depth + 1
  FROM category c JOIN chain ON c.id = chain.parent_id AND c.tenant_id = $1
)
SELECT ad.* FROM attribute_definition ad
JOIN chain ON ad.category_id = chain.id AND ad.tenant_id = $1
ORDER BY chain.depth DESC, ad.sort_order;
```
   If a category's attribute is removed or an item moves category, existing `item_attribute_value` rows for attributes no longer applicable are kept but hidden (DECIDED, D-86; category moves too, D-88).
4. **Payments** are objects with allocations. `sale.paid_total` / `purchase.paid_total` and `payment_status` are denormalised, updated in the same transaction as the allocation. A nightly job should verify them against `payment_allocation` sums.
5. **Aging** is a query, not a table: open amount = `grand_total − paid_total` (minus return credits) bucketed by `current_date − due_date`.
6. **Velocity / ABC / seasonality** are queries over `sale_line` joined to `sale` (posted only). Materialise later if slow; do not pre-build.
7. **Foreign currency**: purchase carries `currency` + `exchange_rate`; line stores both foreign and base unit price; everything downstream is base currency.
8. **Tax**: `document_tax_line` copies the rate at posting. Nothing is written when `tenant.tax_enabled = false`.
9. **Tenant lifecycle** is a column on `tenant`; enforcement (read-only, closed) is middleware in the API (`05-security-multitenancy.md`).

## Invariants (each should become an automated test or DB check)
| # | Invariant | Enforced by |
|---|---|---|
| I1 | `stock_balance.qty_on_hand >= 0` | CHECK |
| I2 | For each (store, batch): Σ `stock_movement.qty_delta` = `stock_balance.qty_on_hand` | engine + `v_stock_balance_mismatch` test/job |
| I3 | `batch`, `stock_movement`, `audit_log` never updated/deleted | triggers + REVOKE |
| I4 | Σ `sale_line_batch.qty` per line = `sale_line.qty` | engine + test |
| I5 | Σ allocated additional cost = Σ additional cost (to the cent) | largest-remainder + test |
| I6 | No row references a parent of another tenant | composite FKs |
| I7 | Every tenant table has forced RLS + policy | `assert_rls_coverage()` in CI |
| I8 | Posted document numbers are unique and gapless per tenant per type | `next_doc_number` + UNIQUE |
| I9 | Posted documents are not edited or deleted, only cancelled/reversed | app + (recommended) triggers |
| I10 | `sale.paid_total` = Σ allocations to that sale | engine + nightly check |
| I11 | A tenant always has ≥ 1 active Admin | app |

## Not modelled yet (deliberate)
Bank/cash accounts and a general ledger (EziTrd tracks receivables/payables, not full accounting); expenses; employees/payroll; serial numbers; expiry/lot tracking beyond batches; multi-currency sales; dated price lists; customer portal; POS shifts; attachments/documents per record. (Idempotency-key table: added in 0011, D-95.)

## Phase 3 additions (migration 0011)
- `line_no int` on every document line table (display order; allocation tie order).
- `purchase_additional_cost_line (additional_cost_id, purchase_line_id, amount_base)`: per-line amounts for `manual` allocation (D-93).
- `purchase_return_line.credit_amount` nullable: NULL = engine default (D-94).
- `idempotency_key (user_id, key, method, path, request_hash, status_code, response_body)` (D-95).

## Phase 3 additions (migration 0012)
- `purchase`, `purchase_return`, `sale`, `sales_return`, `stock_adjustment`: number required only when `status = 'posted'`; a discarded draft is `cancelled` with no number (D-101).
- Trigger `keep_doc_number()` on the same tables: a number, once given, can never change.

## Phase 4 additions (migration 0014)
- `sale.credited_total`, `purchase.credited_total`: return credit applied to the document; `sales_return.applied_total`, `purchase_return.applied_total`: how much of the return's credit settled it (rest on account). CHECK `paid_total + credited_total <= total` on posted sales/purchases (D-111, D-112).
- `sales_return.subtotal`, `tax_total`; `sales_return_line.discount_pct`, `line_total`, `tax_rate_id`, `tax_amount` (copied from the sale line at posting, D-114).
- `sales_return_line_batch (return_line_id, source_batch_id, new_batch_id NULL when not restocked, qty, unit_cost)`: which sale slices a return matched (D-113). RLS on.
- CHECK: a posted `sales_return` has a `sale_id`.
- `payment.voided_at`, `voided_by`, `void_reason` (required when void, D-116).
- `payment.method` may be `withholding` (0015, D-123): then `reference` (receipt number), `withholding_base` and `withholding_rate_pct` are required; written only by the engine's `recordWithholding`. `tenant.withholding_agent`, `tenant.withholding_goods_threshold`, `customer.withholds_tax`.
- `purchase_line.tax_rate_id`, `tax_amount` (D-114).

## Phase 4 additions (migrations 0016, 0017)
- `platform_tax_default (kind PK 'vat'|'withholding', name, rate_pct)`: seeded VAT 15 % and Withholding 3 %; no tenant data, no RLS (allow-listed); app role SELECT only. Copied into the tenant's `tax_rate` when it turns tax on and owns no rate of that kind (D-126).
- `purchase_return.subtotal`, `tax_total` (CHECK `credit_total = subtotal + tax_total`); `purchase_return_line.tax_rate_id`, `tax_amount`, copied from the purchase at posting (D-125).
