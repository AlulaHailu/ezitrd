# 01 — Product brief

## Vision
A simple, fast web system where a small trader can buy from vendors, hold stock in one or more stores, sell on cash or credit, and always know: what is in stock, what it really cost, who owes me, whom do I owe, and what is selling. Each business feels the system is its own (company name, logo, brand colour). Everyone uses one address, `ezitrd.com`; the sign-in (email + password) opens the right business (D-152).

## Target users
- **First target:** wholesalers and importers (they feel the pain of landed cost, batches, credit sales).
- Tenant sizes: 1-person business up to ~20 users, 1–10 stores.
- Language: English UI (Amharic later). Ethiopian calendar display/entry option (stored as Gregorian). Base currency ETB; foreign currency allowed on purchases.

## Roles (per tenant)
Admin, Manager, Storekeeper, Sales, Viewer. Presets are editable by the Admin. **Admin has all permissions** so a one-person business works with a single user. Optional store-level restriction per user. Details in `05-security-multitenancy.md`.

## Modules and requirements

### 1. Catalog
- **Dynamic categories**, unlimited depth (Electronics → Mobile → Screen).
- **Attribute templates inherited down the tree.** A category defines attributes (text, number, select, boolean, date; required or not). Items in a category get all attributes of the category and its ancestors. Example: Electronics defines Brand; Mobile adds Model; Screen adds Screen type.
- **Item:** SKU, name, category, base unit of measure, default sale price, optional tax class, optional barcode, active flag, attribute values. Optional alternative units with conversion factors (e.g. carton = 12 pcs).
- **Cost is not an item attribute.** It is derived from purchase batches (landed cost, FIFO). The UI shows "last cost" / "current batch cost" as read-only.
- Per-store min stock / reorder quantity.

### 2. Parties
- **Vendor:** name, address, specialty, contact person, phone, email, TIN, default currency, payment terms (days), notes.
- **Customer:** type (wholesale / one-time), group, name, address, phone, TIN, notes, credit limit, payment terms. Customer group price overrides on top of the item default price. (Dated price lists: later.)

### 3. Stores and transfers
- **Store:** code, name, location, responsible person (a user), active flag.
- **Transfer:** from store → to store, items and quantities, date, **extra transfer cost**, status (draft → in transit → received / cancelled). Transfer cost is added to the unit cost of the moved batches (see stock engine).

### 4. Orders and purchases
- **Purchase order (PO):** vendor, order date, expected delivery date, lines (item, qty, price), currency + rate, status path Draft → Sent → Partly received → Received → Closed ("Close remaining short" when the vendor won't deliver the rest). **A PO has no stock or financial effect.**
- **Purchase (receipt):** created when goods arrive. **Partial deliveries allowed**: each delivery is its own purchase linked to the PO line; PO status moves to partly received / received. A purchase can also be created without a PO.
- **Additional costs** on a purchase (freight, customs, clearing, insurance, other) are allocated to lines (by value by default; by quantity or manual optional) to produce **landed unit cost**. A cost can be flagged as payable to the vendor or paid to someone else (default: paid to someone else).
- **Payment status:** unpaid / partial / paid (derived from payments).
- **Foreign currency:** per-purchase currency and entered exchange rate; base-currency values stored on every line.
- **Purchase return** to vendor reduces stock at the original batch cost and creates a vendor credit.

### 5. Sales
- **Sale:** customer, store, date, cash or credit, due date (credit), multiple lines (item, qty, unit price, discount), payment received at sale (optional), notes.
- Price resolution: customer-group price → item default price; user may override if permitted (`sales.override_price`).
- Credit control: credit limit + due dates + aging. Tenant setting: **warn** or **block** when over limit; override needs `sales.override_credit_limit`.
- Sale consumes stock FIFO; COGS and margin are stored per line.
- **Sales return:** restocks into a new batch at the original batch cost (restock optional, e.g. damaged), reduces receivable or issues credit.

### 6. Money
- **Payments** are their own object, in or out, against a customer or vendor, with allocations to one or more documents. Unallocated amount stays "on account".
- **Receivables / payables aging** buckets: current, 1–30, 31–60, 61–90, 90+ days.

### 7. Inventory control
- Stock by item × store × batch. Adjustments (count, damage, loss, expiry, opening balance) post as movements with a reason.
- Movement ledger is append-only and drives every stock report.

### 8. Dashboard, reminders, analytics
- **Dashboard** (role-based widgets): sales today/month, receivables overdue, payables due, stock value, low/out-of-stock count, top movers, recent documents.
- **Reminders** (in-app + email in R1; SMS in R1.1, metered): cash collection due/overdue, below minimum stock, out of stock, PO delivery overdue, trial/subscription ending.
- **Analytics:** fast movers (velocity), ABC classification, slow/dead stock, **seasonality** (which items sell in which months — needs ≈12 months of data, so ships in R1.1 but data is captured from day 1).

### 9. Tax (optional, per tenant)
- Setting `tax_enabled` default **off**. When on, tenant defines tax rates (VAT, withholding, other); documents get tax lines; reports show tax totals.
- The VAT registration threshold (ETB 2,000,000 annual turnover) is **sourced**; actual rates must be entered by the tenant — never hardcoded.

### 10. SaaS layer
- Self-signup with trial, email verification, bot protection, rate limits.
- Tenant lifecycle: Trial → Active → Grace → Read-only → Closed.
- Online subscription payment from day 1 with manual activation fallback (gateway not yet chosen/verified).
- Platform admin console (platform staff only): tenants, plans, subscriptions, support tools. **Not yet drawn in mockups.**
- Tenant branding: company name, logo, brand colour shown in header, documents and login page.

## Release plan
| Release | Scope |
|---|---|
| **R1** | Everything above except SMS, seasonality report, e-invoice integration, POS |
| **R1.1** | SMS reminders (metered), seasonality analytics, e-invoice integration |
| **Later** | POS/touch sales, Amharic UI, barcode scanning, customer portal, dated price lists, multi-currency sales |

## Key flows
1. **Order → Purchase → Stock:** PO created (no effect) → goods arrive → purchase posted with additional costs → batch created at landed cost → stock up → vendor payable created.
2. **Sale:** pick customer/store → add lines → system proposes price → FIFO allocation → COGS + margin computed → stock down → receivable (if credit) → reminder if overdue.
3. **Transfer:** dispatch from store A (stock down at A, in transit) → receive at B (child batch created at source cost + transfer cost per unit).
4. **Collect cash:** record payment → allocate to invoices → aging updates → reminder cleared.
