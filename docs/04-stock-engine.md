# 04 — Stock engine (FIFO + landed cost)

Package: `packages/stock-engine`. Pure TypeScript functions that take a transaction handle (from `withTenant`) and write through SQL. **No other code may write `batch`, `stock_movement` or `stock_balance`.** Build and test this package before any UI that depends on it.

## Vocabulary
- **Batch**: one receipt of one item into one store at one landed unit cost. Immutable.
- **Balance**: remaining quantity of a batch in a store (`stock_balance`).
- **Movement**: one signed ledger row. Corrections are new rows, never edits.
- **FIFO order**: `batch.received_date ASC, batch.created_at ASC, batch.id ASC`.
- **Landed cost**: goods cost in ETB + allocated additional costs, per unit.

## Numbers and rounding (all with decimal.js)
- Money 2 dp, unit cost 4 dp, qty 3 dp. Rounding mode: half-up.
- **Largest-remainder allocation** (`allocate(total, weights)`): compute exact shares in cents, floor each, then give the leftover cents to the largest fractional remainders (ties: lowest line order). Result always sums exactly to `total`.
- Unit cost is stored to 4 dp, so `qty × unit_cost` can differ from the exact line cost by up to ~0.00005 × qty. Line COGS = Σ over consumed batches of `round2(qty_i × unit_cost_i)`. Tests allow a 0.01 tolerance per batch consumed when comparing against exact figures.
- Never compute with JS numbers. Pass money/qty as strings.

## Operations

All operations: run inside one transaction; validate date window and period lock; write audit_log; fail with typed errors; leave **nothing** behind on failure.

### postPurchase(purchaseId)
1. Purchase must be `draft`. Check `purchase_date` vs `tenant.period_locked_until` and `backdate_window_days`.
2. For each line: `unit_price_base = round4(unit_price × exchange_rate)`; `line_total_base = round2(qty × unit_price × exchange_rate)`.
3. For each additional cost (ETB): allocate across lines with `allocate(amount, weights)` where weights = `line_total_base` (`by_value`), `qty` (`by_qty`) or user-supplied amounts (`manual`). Line `allocated_additional_cost` = sum over costs.
4. `landed_unit_cost = round4((line_total_base + allocated_additional_cost) / qty)`.
5. Create one batch per line: `batch_no = next_doc_number('BAT')`, `received_date = purchase_date`, `qty_received = qty`, `unit_cost = landed_unit_cost`, `source_type='purchase'`.
6. Insert `stock_movement(purchase_in)`; upsert `stock_balance`.
7. Update linked `purchase_order_line.qty_received`; set PO status `partially_received` or `received` (received when every line `qty_received >= qty_ordered`). A PO can also be set `closed` ("Close remaining short" in the mockup) when the vendor will not deliver the rest; closing changes no stock.
8. Totals: `goods_total = Σ line_total_base`; `additional_cost_total = Σ extra`; `vendor_payable_total = goods_total + Σ(extra where payable_to_vendor) + tax_total`. Number via `next_doc_number('PUR')`; status `posted`.
9. Payment at purchase (optional) creates a `payment(direction='out')` + allocation in the same transaction.

### postSale(saleId)
1. Sale must be `draft`; date/period checks; credit control (see below).
2. Group lines by item; process items in ascending `item_id` order (deadlock avoidance).
3. For each item, lock candidate batches:
```sql
SELECT sb.batch_id, sb.qty_on_hand, b.unit_cost
FROM stock_balance sb JOIN batch b ON b.tenant_id = sb.tenant_id AND b.id = sb.batch_id
WHERE sb.tenant_id = $1 AND sb.store_id = $2 AND sb.item_id = $3 AND sb.qty_on_hand > 0
ORDER BY b.received_date, b.created_at, b.id
FOR UPDATE OF sb;
```
4. Consume greedily in that order. If total available < requested → throw `INSUFFICIENT_STOCK {item, requested, available}`; nothing is written.
5. For each slice: insert `sale_line_batch`, `stock_movement(sale_out, qty_delta = -slice)`, decrement `stock_balance`.
6. `sale_line.cogs = Σ round2(slice_qty × slice_unit_cost)`; `sale.cogs_total = Σ line cogs`.
7. Totals; tax lines if `tax_enabled` (D-114: one tax per rate on the summed base, split to lines by largest remainder); number via `next_doc_number('SAL')`; status `posted`.
8. Cash sale: paid in full at posting. Credit sale: optional part payment. Either creates `payment(in)` + allocation (D-115).
9. A sale dated earlier than already-posted sales still consumes the **current** FIFO queue; the engine never re-costs past sales.

**Credit control** (D-112): balance = Σ posted sales − Σ posted sales-return credits − Σ posted payments in. If `balance + this sale's unpaid part > credit_limit` (0 = no credit): warn mode → `CREDIT_LIMIT` until the caller passes `confirmOverLimit`; block mode → `CREDIT_LIMIT` unless `confirmOverLimit` and `canOverrideLimit` (`sales.override_credit_limit`). The customer row is locked `FOR UPDATE` during the check.

### dispatchTransfer(transferId) / receiveTransfer(transferId, receivedDate)
- **Dispatch**: FIFO-consume from `from_store` exactly like a sale (lock, order, consume). Write `transfer_line_batch(source_batch_id, qty, source_unit_cost)`, `stock_movement(transfer_out)`, decrement balances. Status `in_transit`. Goods in transit belong to no store; valuation reports must show them separately (sum of `transfer_line_batch` of in-transit transfers).
- **Transfer cost per unit**: `allocate(extra_cost, weights = qty of each transfer_line_batch row)` gives each row an amount; `transfer_unit_cost = round4(row_amount / qty)`. (By quantity; DECIDED, D-97.)
- **Receive**: for each `transfer_line_batch` create a **child batch** in `to_store`: `batch_no = parent_batch_no + '-' + n`, `parent_batch_id = source`, `received_date = parent.received_date` (keeps FIFO age; D-33), `unit_cost = source_unit_cost + transfer_unit_cost`, `source_type='transfer'`. Insert `stock_movement(transfer_in)`, upsert balance, set `dest_batch_id`. Status `received`.
- **Cancel** an in-transit transfer: reverse by crediting stock back to the **original** batches with `transfer_in`-type reversing movements referencing the `transfer_out` ids (`reverses_movement_id`). Transfer cost is dropped.

### cancelPurchase / cancelAdjustment / cancelPurchaseReturn(id, reason) (D-106…D-108)
1. Lock the document (`FOR UPDATE`), require `status = 'posted'` and a reason. Purchase: refuse if a posted payment is allocated (`has_payment`); lock its PO.
2. Lock balance rows in the usual order (items ascending, FIFO within an item).
3. Every original movement that added stock must still find its full quantity in its batch and store, else refuse with `stock_used` before writing anything.
4. Write one reversing movement per original movement: same `movement_type`, opposite sign, same batch and unit cost, `reverses_movement_id` set, dated today (tenant time zone; date rules apply).
5. Purchase: subtract the quantities from the PO lines and recompute the PO status. Set `cancelled` + who/when/why, keep the number, audit.
Tests: `packages/stock-engine/test/cancel.int.test.ts`; random cancels are part of the property test.

### postSalesReturn(returnId) (D-113)
- The return names one posted sale; every line names a line of it. The sale row is locked (no concurrent over-return).
- Match returned qty against the batches that sale line consumed (`sale_line_batch`), **last-consumed first**, skipping what earlier posted returns of that line already matched. Return qty may not exceed sold qty minus already returned. Each matched slice is recorded in `sales_return_line_batch` (migration 0014).
- `restock = true`: create a child batch in the return store: `unit_cost = original slice unit_cost`, `received_date = original batch received_date` (D-34), `sales_return_in` movement, balance upsert, set `new_batch_id`.
- `restock = false` (damaged): no stock movement; the cost stays in COGS (no recovery). Revenue is still credited.
- `credit_total = Σ qty × sale unit_price × (1 − discount)` + tax at the rates copied on the sale. The credit first settles what the sale still owes (`sale.credited_total`, `sales_return.applied_total`); the rest stays on account (D-112).
- Posted sales and posted sales returns are never cancelled (e-invoice rule); correct with a new return.

### postPurchaseReturn(returnId)
- Specify the batch being returned (default: the batch the purchase line created). `qty ≤ qty_on_hand` of that batch. `purchase_return_out` movement at batch cost.
- `credit_amount` defaults (NULL on the draft) to `qty × unit_price_base` (goods price, not landed extras); a batch not created by a purchase defaults to batch cost (D-94); user may edit. Reduces vendor payable: first what the linked purchase still owes (`purchase.credited_total`), the rest on account (D-112). Additional costs already paid to third parties are not recovered.

### postAdjustment(adjustmentId)
- Decrease (`qty_delta < 0`): `batch_id` required, or omit to FIFO-consume. `adjustment_out` movements.
- Increase / opening (`qty_delta > 0`): `unit_cost` required; creates a new batch (`source_type = 'adjustment'|'opening'`), `adjustment_in`/`opening` movement.
- Reasons: count, damage, loss, expiry, opening, other. Audit-logged; requires `stock.adjust`.

### Payments (D-111, D-115, D-116) — `payment.ts`
- `recordPayment({direction, partyId, date, amount, method, allocations[]})`: date rules apply; allocations only to posted documents of the same party, each ≤ outstanding, Σ ≤ amount; rest on account. Documents locked in id order.
- `allocatePayment(paymentId, allocations[])`: allocate money still on account.
- `voidPayment(paymentId, reason)`: reason required; refused in a locked period; allocations stop counting.
- Every change recomputes the document's `paid_total`, `credited_total`, `payment_status` from sources (`settle.ts`).

### Balances, aging, statements (D-117) — `balances.ts` (read-only)
`partyBalance`, `aging(kind, asOf)` (current / 1–30 / 31–60 / 61–90 / 90+ by due date, plus negative "unapplied"), `statement(kind, party, from, to)` (opening, running balance, closing). Posted documents and posted payments only.

### Date rules (D-36)
`movement_date` must be `> period_locked_until`, `>= today − backdate_window_days` (default 7, ESTIMATED) and not in the future, in the tenant time zone. No per-posting override in R1: an Admin widens the window in Settings (D-92).

### Concurrency
- Always lock `stock_balance` rows `FOR UPDATE` in FIFO order; process items in ascending id order.
- On `40001` / `40P01` (serialization/deadlock) retry the whole operation up to 3 times.
- POST endpoints accept an `Idempotency-Key` header (`idempotency_key` table, migration 0011, D-95).

## Reports derived from the engine
- **Stock on hand** (item × store) = Σ `qty_on_hand`; **valuation** = Σ `qty_on_hand × unit_cost` (+ in-transit shown separately).
- **COGS / margin** per sale line from `sale_line.cogs`.
- **Reconciliation**: `SELECT * FROM v_stock_balance_mismatch;` must return zero rows. Run in tests and as a nightly job per tenant.

## Test cases (write these FIRST; they are the acceptance tests for Phase 3)

Implemented in `packages/stock-engine/test/engine.int.test.ts` (T1–T7, T9–T14), `money.int.test.ts` (T8, credit control, payments, void, tax, aging, statements — Phase 4), `fifo.test.ts` (unit, T9) and `property.int.test.ts` (3 seeds × 120 random operations).

| # | Scenario | Expected |
|---|---|---|
| T1 | Buy 100 @ 50 + freight 500 → batch A. Buy 100 @ 60 → batch B. Sell 150. | A landed **55.00**; B **60.00**; COGS = 100×55 + 50×60 = **8,500**; A=0, B=50 |
| T2 | Continue T1: transfer 40 of B to store 2 with transfer cost 200. | Child batch **65.00** (60 + 200/40); B left 10; valuation before 50×60 = 3,000 → after 10×60 + 40×65 = 3,200 = 3,000 + 200 |
| T3 | USD purchase, rate 158: 60 OLED @ 8.50 + 100 chargers @ 1.20. Extra costs 23,000 (freight 8,000 + customs 12,000 + clearing 3,000) by value; vendor owed goods only; paid 50,000. | Line values 80,580.00 and 18,960.00 (total **99,540.00**); allocation 18,619.05 and 4,380.95 (sum 23,000.00); landed **1,653.32** (1,653.3175) and **233.41** (233.4095); vendor owed **49,540.00**; payment_status `partial` |
| T4 | PO-0042: OLED 200 ordered, Charger 300 ordered. Purchase 1 receives 60 OLED + 100 chargers. | PO status `partially_received`; received 160 of 500; a second purchase of 140 OLED + 200 chargers → `received`; alternatively "close remaining short" after purchase 1 → `closed` |
| T5 | Sell 11 when 10 on hand. | `INSUFFICIENT_STOCK`; zero rows written (movements, balances, numbers unchanged) |
| T6 | Two concurrent sales of 10 each when exactly 10 on hand (run in parallel against real Postgres). | Exactly one succeeds, the other `INSUFFICIENT_STOCK`; no negative balance; reconciliation view empty |
| T7 | SAL-0231 sample: 20 OLED @ 1,890 consuming B-0098 (12 @ 1,420) + B-0104 (8 @ 1,505); 10 batteries @ 405 consuming batch B-0091 @ 290 (from the Sale mockup). | OLED COGS 17,040 + 12,040 = 29,080; battery 10 × 290 = 2,900; **COGS 31,980**; revenue 41,850; **margin 9,870 = 23.6%** |
| T8 | Return 5 OLED from T7. | Matched last-consumed-first: 5 from B-0104; child batch `B-0104-n`, qty 5, cost **1,505.00**, received_date = B-0104's date; credit 5 × 1,890 |
| T9 | `allocate(100.00, [1,1,1])` | 33.34, 33.33, 33.33 (sum 100.00); `allocate(0.01,[1,1])` → 0.01, 0.00 |
| T10 | Post a sale dated 8 days ago with window 7; and one on/before `period_locked_until`. | Both rejected with `DATE_NOT_ALLOWED`; nothing written |
| T11 | Transfer TRF-0015: 28 pcs from B-0104 with 15/unit transfer cost (total 420). | Child `B-0104-1` in Bole, qty 28, cost **1,520.00** (1,505 + 15) |
| T12 | Force an exception after the FIFO loop of a sale. | Rollback: no `sale_line_batch`, no movement, balances unchanged, document number not consumed |
| T13 | Purchase return of 10 from a 100-unit batch bought at unit price 50 with landed 55. | Stock −10 at cost 55; vendor credit 500 (goods price), not 550 |
| T14 | Tenant isolation: tenant B's engine call using tenant A's batch id. | Not found / zero rows (RLS + composite FK); never touches A's data |

Add property tests: random sequences of purchases, sales, transfers, returns, adjustments must always satisfy invariants I1–I5 and I10 from `03-data-model.md` and leave `v_stock_balance_mismatch` empty.
