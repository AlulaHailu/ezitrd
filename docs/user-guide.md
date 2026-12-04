# EziTrd — first steps (beta)

For the owner or manager of a business in the EziTrd beta. **Draft: the owner reviews the wording before it goes to
beta users (B9).** Menu names below are what you see on the left of the screen; you only see menus your role allows.

## 1. Sign in
- You get an email "You're invited to <your company> on EziTrd". Open the link within 3 days, choose a password (at least 10 characters), sign in.
- Everyone signs in at `https://ezitrd.com/login` with their email and password. Bookmark it.
- If your email works for more than one business (for example you keep the books for two companies), EziTrd asks "Choose a workspace" after the password: pick the business. One browser shows one business at a time; to switch, sign out and sign in again.
- After 15 minutes without using the screen you are signed out (a warning appears 1 minute before). This protects the
  shop computer. Your work that was saved stays saved.
- **EziTrd icon on your phone or tablet** (optional): it opens EziTrd like an app, without the browser's address bar.
  - **Android (Chrome):** open `https://ezitrd.com/login`, tap **⋮** (top right), then **Add to home screen** or
    **Install app**, then **Install** / **Add**.
  - **iPhone / iPad (Safari):** open `https://ezitrd.com/login`, tap the **Share** button (square with an arrow up),
    then **Add to Home Screen**, then **Add**.
  - The icon is EziTrd's green "E", the same for every business; your business name and logo appear after you sign in.
  - It still needs the internet (nothing is kept on the phone), and the 15-minute sign-out still applies. On an
    iPhone the icon keeps its own sign-in (sign in once more inside it) and has no Back button: use the menu (☰)
    and the "← back" links on the pages.

## 2. Set up (once, about 30 minutes)
1. **Settings**: company name, logo, colour; calendar for dates (Ethiopian or Gregorian). Tax stays **off** unless
   your accountant tells you to turn it on.
2. **Stores and units**: your shops/warehouses (for example Merkato, Bole) and the units you sell in (pcs, box,
   carton, kg).
3. **Users**: invite the people who work with you and give each a role (Sales, Store keeper, Accountant …). Each
   person has their own sign-in; never share one.

## 3. Bring in your lists (Import)
Use **Import** to load items, customers and vendors from a spreadsheet saved as CSV (Excel: File → Save as → CSV).
The first row holds the column names below. Press **Check** first: EziTrd shows every wrong line with the reason and
imports nothing until all lines are right, then **Import**.

| List | Must have | May have |
|---|---|---|
| Items | `sku`, `name`, `category`, `base_unit` | `default_price`, `barcode`, `description` |
| Customers | `name` | `type`, `group`, `address`, `phone`, `email`, `tin`, `notes`, `credit_limit`, `payment_terms_days` |
| Vendors | `name` | `address`, `specialty`, `contact_person`, `phone`, `email`, `tin`, `currency`, `payment_terms_days`, `notes` |

Categories in the items file are made for you; write sub-categories as `Electronics > Mobile`.

## 4. Opening stock
**Adjustments → New → Opening stock**: for each store, enter what is on the shelf today and what each unit cost you.
Post it. From now on stock changes only through purchases, sales, transfers, returns and adjustments, and EziTrd
values it first-in, first-out from what you actually paid.

## 5. Daily work
| You want to | Go to |
|---|---|
| Order from a vendor | **Orders** (no effect on stock until the goods arrive) |
| Receive goods (with freight, customs, other costs) | **Purchases** (or "Receive goods" on the order) |
| Sell (cash or credit) | **Sales** → add lines → **Post**. Credit sales over the customer's limit ask for confirmation. |
| Take money from a customer / pay a vendor | **Payments** |
| See who owes you / whom you owe | **Receivables** / **Payables**; a customer's **Statement** |
| Move goods between stores | **Transfers** (dispatch, then receive) |
| See what is in stock and what it is worth | **Stock** |
| Correct a mistake | Open the posted document → **Cancel** (with a reason). Nothing is deleted; EziTrd records the reversal. |

Printed invoices are marked "Layout not verified" during the beta: check them with your accountant before giving one
to a customer.

## 6. Dashboard, reminders and reports
**Dashboard** is the first screen after sign-in. Each person sees only the parts their role allows. At the top: sales
for the period you choose (7 days, 30 days, 13 weeks or 52 weeks, always ending today), without tax and before returns,
with the change against the same number of days just before; top customer, biggest sale, gross margin and stock value;
sales per store; a bar chart of sales per day / week ("Show as table" lists the figures); top customers and, for
managers, sales by seller. Below: cash to collect by customer, payables due, stock alerts (out of stock, at or below
the minimum), fast movers of the last 30 days, and deliveries still waiting from vendors.

On a new sale, each line shows **Available** — the stock left in the chosen store (red when you ask for more). It is
a guide only; posting checks the stock again.

**Reminders** (the bell at the top, with the number you have not read). EziTrd checks every few minutes and adds a
reminder once when something needs you; it disappears by itself when the matter is settled:

| Reminder | When it appears | Goes away when |
|---|---|---|
| Cash to collect | a credit sale is due in the next few days (3 unless you change it), and again when it is overdue | the customer has paid |
| Payment to a vendor | a purchase you still owe is due soon, and again when overdue | you have paid |
| Low stock | an item is at or below the minimum you set for that store (item form → reorder) | stock is above the minimum again |
| Out of stock | an item is at 0 in a store | stock arrives |
| Delivery overdue | an order sent to a vendor is past its expected date | the goods are received or the order is closed |

Mark a reminder as read when you have seen it; that changes only your own list, not your colleagues'. Each person
gets **one email a day** (from about 07:00) listing the reminders still open for them; no open reminders, no email.
The owner or manager can turn each reminder on or off, choose app and/or email, and set "days before due" in
**Settings → Reminders**. Set a minimum for each item and store if you want low-stock reminders.

**Reports**:
- **Fast movers**: what sold most in a period (last 30 days unless you change the dates), per day, and for how many
  days the stock on hand will last at that speed.
- **ABC**: items ranked by sales value (last 90 days). **A** = the few items that bring about 80 % of your sales,
  **B** = the next 15 %, **C** = the rest. Keep A items always in stock.
- **Slow and dead stock**: items you hold but have not sold for 30 days (slow) or 90 days (dead). Both numbers can
  be changed on the screen. Money is tied up in these.

Cost, margin and stock value appear only for roles allowed to see costs.

## 7. Problems and questions
During the beta, report anything that looks wrong, is slow or is confusing:
- **Email:** support address to be set up (B4) · **Phone/Telegram:** the owner's number (to fill in).
- Say: your business name, what you clicked, what you expected, what happened, and a photo
  of the screen if you can. Never send your password.
- If support needs to see what you see: **Settings → Support access → Let EziTrd support see my data for 24 hours**
  (Admin only; you may write what the problem is). EziTrd support can then **look** at your screens for 24 hours but
  cannot change anything. A banner shows on every page while it is open; **End now** stops it at once. Settings →
  Support access lists every screen they opened.

Your data stays yours: **Settings → Your data → Download all data** gives you everything (items, stock, purchases,
sales, payments, customers, vendors, users without passwords, history of changes) as spreadsheets in one ZIP file, at
any time, even after the trial has ended. You can leave the beta whenever you want (see the beta agreement).
