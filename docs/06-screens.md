# 06 — Screens and mockups

Mockups are in `docs/mockups-source/` as design-canvas source files (`*.dc.html` + `canvas.json`). They define layout, content and sample data and are the authority for screen content. They are **not** production code and were not visually render-tested; open them in a browser or Claude's design canvas, or treat the HTML as a layout reference. The description column below was written from the files' visible text. Look: Inter font, brand colour is a tenant setting (default `#0F6E56`), fictional tenant "Selam Import & Wholesale PLC". Sample data is labelled as sample.

## Drawn (10) — what each mockup actually shows
| Screen | File | Content (from the mockup) | Permissions |
|---|---|---|---|
| Sign in | `Main.dc.html` | Tenant name + logo initial, "Sign in to your workspace", `selam.ezitrd.com`, email, password, "Forgot password?", note that the workspace is separate from every other company | public |
| Dashboard | `Dashboard.dc.html` | "Manager view · this month". KPIs: Cash to collect 1,284,500 (412,000 overdue); Payables due in 7 days 689,200 (2 vendors); Sales this month 3,420,000 (31 sales); Gross margin 18.4% (FIFO cost basis). Tables: Cash to collect by customer; Stock alerts (out of stock / below minimum with "18 of 60" style); Fast movers last 30 days (OLED 142, Charger 118, USB-C 96, LCD 71, Battery 54 units); Deliveries waiting (PO-0042 160 of 500 received, PO-0045 0 of 500) | `dashboard.view`; margin needs `reports.cost_margin` |
| Items & categories | `Items.dc.html` | Category tree (Electronics > Mobile > Screen, Battery, Charger, Accessories; Hardware > Building materials), "Add category"; item card OLED screen 6.1 in: SKU, base unit, default price 2,100, stock on hand 78, FIFO stock value 116,790, reorder level 40 per store; note "Cost is calculated from purchase batches. It is never typed on the item."; attributes table with **"Defined in"** column showing inheritance (Brand and Warranty from Electronics, Condition from Mobile, Model and Screen type from Screen); stock by store and batch, oldest first | `items.view/manage` |
| Purchase | `Purchase.dc.html` | PUR-0087 "Receiving goods from order PO-0042 · delivery 1 of 2": vendor, receiving store, date, currency, exchange rate, payment due; lines with USD price, ETB value and landed cost each; additional costs table (Freight, Customs duty, Clearing; allocation "By value"); money summary (goods 99,540; additional 23,000; total landed 122,540; paid 50,000; owed 49,540; "Partially paid"); preview "On posting, this creates: batch for 60 OLED at 1,653.32, batch for 100 chargers at 233.41, stock in at Merkato, PO-0042 moves to Partly received"; Post purchase / Save draft | `purchases.*` |
| Sale | `Sale.dc.html` | SAL-0231 "Credit sale · Merkato store": customer group note (Wholesale, 10% below default price), lines with stock-on-hand hint and **"Cost taken, oldest first"** per batch (12 from B-0098 @1,420; 8 from B-0104 @1,505; 10 from B-0091 @290), credit check ("353,850 of 500,000; 312,000 already overdue; warning only"), totals (subtotal 41,850; tax "Off in settings"; COGS 31,980; margin 9,870 · 23.6%), Post sale / Save draft | `sales.*`; cost lines need `reports.cost_margin` |
| Settings | `Settings.dc.html` | Company and branding (name, subdomain, logo upload, brand colour); Preferences (calendar for dates, base currency, backdating window, **"Block sales that would make stock negative"**, "Block sales over the customer credit limit"); Tax (**"Enable taxes (VAT, withholding and others)"** toggle, tax table with `[SET YOUR RATE]` placeholders, Add tax); Reminders (in-app notifications, **daily email digest**, SMS "Coming in release 1.1") | `settings.manage` |
| Receivables aging | `Aging.dc.html` | Total owed 1,284,500; overdue 412,000 (2 customers); not yet due 872,500 (2 customers); by-customer buckets (Current, 1–30, 31–60, 61–90, Over 90) with "credit used % of limit"; selected customer panel (Kebede Hardware: limit 500,000, owed 312,000, oldest unpaid SAL-0188 21 days late) with **Record payment / Send reminder / Print statement** and a statement (SAL-0188 412,000; payment −100,000 on 12 Nov; balance 312,000) | `payments.view/record` |
| Purchase order | `Order.dc.html` | PO-0042 Shenzhen Parts Ltd, ordered 3 Nov 2026, expected 28 Nov 2026, USD, receives into Merkato; ordered / received / remaining / progress per line; **Receive goods** and **Close remaining short** actions; deliveries so far (PUR-0087); status path **Draft → Sent → Partly received → Received → Closed**; note "An order changes no stock." | `orders.*` |
| Store transfer | `Transfer.dc.html` | TRF-0015 Merkato → Bole; status Draft → In transit → Received; line: OLED, from batch B-0104, 28 pcs, batch cost 1,505, transfer cost each 15, new cost 1,520; transport 420 shared over 28 pieces; "On receipt at Bole, batch B-0104-1 is created… keeps the received date of 14 Nov 2026"; Mark received / Cancel transfer | `transfers.*` |
| Start your trial | `Signup.dc.html` | Marketing panel + form: company name, web address (`.ezitrd.com`), your name, email, password, terms checkbox, "Create my workspace"; trial length and limits are placeholders (`[TRIAL LENGTH]`, `[LIMITS]`); "We send a link to confirm your email before the workspace is created. You become the Admin." | public |

All screens share a left nav in sections (D-143): Overview (Dashboard, Reports), Sales (Sales, Customer returns, Customers), Purchasing (Purchase orders, Purchases, Returns to vendors, Vendors), Inventory (Stock, Items, Transfers, Adjustments), Finance (Payments, Receivables, Payables, Tax summary), Administration (Stores and units, Import, Users, Settings); header shows tenant logo/name and the signed-in user with role; footer "Powered by EziTrd". Sample data is labelled "Sample data".

Messages (D-144): the app never uses browser pop-ups. Questions ("Discard this draft?") use the in-app confirmation box; form checks show as an in-app message under the field; refusals from the server show in the page's message area; a page that fails shows an in-app error card with "Try again".

## Mockup vs. design: conflicts you must resolve (do not silently pick)
1. **Negative stock.** The Settings mockup has a toggle "Block sales that would make stock negative… turn off only if you sell before receiving goods." The database design (D-35) forbids negative stock in R1 (`stock_balance` CHECK ≥ 0, engine rejects). Recommendation: render the toggle **on and disabled** in R1, or remove it; supporting negative stock needs a separate design (deficit batches, cost backfill when goods arrive). Logged as Q18.
2. **Signup order.** The mockup creates the workspace only after email confirmation, so a `pending_signup` table exists (migration 0001) and the flow in `05-security-multitenancy.md §5` follows the mockup.
3. **PO statuses** follow the mockup (Draft, Sent, Partly received, Received, Closed) plus `cancelled`.
4. **Email reminders** are shown as a *daily digest*; the data model's `reminder_rule.channels` should treat `email` as digest delivery (immediate email is not drawn).

## Consistent sample data (use it for seeds and demo fixtures)
- Tenant: Selam Import & Wholesale PLC. Stores: Merkato (main), Bole.
- Batches: B-0098 (12 @ 1,420, Merkato), B-0104 (38 @ 1,505, Merkato), B-0104-1 (28 @ 1,520, Bole).
- PO-0042 Shenzhen Parts: OLED screen 200 ordered / 60 received; Charger 300 ordered / 100 received.
- PUR-0087: USD rate 158; 60 OLED @ 8.50 + 100 chargers @ 1.20; extra costs 23,000 ETB (freight 8,000, customs 12,000, clearing 3,000); goods 99,540; paid 50,000; owed 49,540.
- SAL-0231: 20 OLED @ 1,890 (12 from B-0098 @ 1,420, 8 from B-0104 @ 1,505) + 10 Battery @ 405 (from B-0091 @ 290); COGS 31,980; margin 9,870 (23.6%).
- TRF-0015: 28 pcs, 15 per unit transfer cost.
- Aging: total 1,284,500; overdue 412,000; Kebede Hardware owes 312,000 (21 days overdue, limit 500,000).

## NOT drawn yet (build from the product brief; ask the owner before inventing visual style)
Platform admin console (tenants, plans, subscriptions, support/impersonation with audit); roles & permissions editor; users list/invite; vendor list + detail (statement, payables); customer list + detail (statement, aging, credit); store list/detail; stock on hand / valuation report; stock adjustment; sales return; purchase return; payment entry and allocation; notifications/reminder settings; reports (fast movers, ABC, slow stock, seasonality); billing/subscription page; audit log viewer; password reset; email verification; read-only/expired banners; empty states; mobile layouts.

## UX principles agreed during design
- A one-person business should never feel enterprise: sensible defaults, one default store, walk-in customer, hide tax UI until enabled.
- Show cost/margin only to roles with `reports.cost_margin`.
- Keyboard-friendly multi-line entry for sales and purchases (this is where users spend their day).
- Every posted document is read-only; "cancel" creates reversals, with a reason.
- Sample/demo data must always be visibly labelled as sample.
