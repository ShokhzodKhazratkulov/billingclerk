# Ship.Cars-derived feature specs — P-B / P-C / P-D

Source: read-only logged-in audit of Ship.Cars SmartHaul Carrier TMS (2026-06-29).
Each spec maps a Ship.Cars capability onto BillingClerk's billing/AR charter.
Money is **integer cents** everywhere. New tenant tables carry `orgId` + RLS.
Stack stays **TanStack Table + shadcn + Recharts** (NOT MUI DataGrid — that's their choice).

Build order: P-A (done) → **P-B → P-C → P-D**. Each: build → validate (tsc/tests/build/live-DB) →
commit → PR → merge → deploy → user smoke → bug-hunt same-class → next.

---

## P-B — Per-order billing state + invoice draft (the keystone)

### What Ship.Cars does (observed)
Order detail right rail:
- **PAYMENT** card: a status badge **"NOT BILLED"**, `Carrier Pay $600`, `Receivables $600` (two distinct money lines).
- **INVOICE** card: a generated draft PDF (`#jkx-5279.pdf`) with a **DRAFT** badge and inline **view / edit / void** icons, plus **"Auto generated invoice is TURNED ON"** (a per-order auto-invoice toggle).

### The real BillingClerk gap (measured)
- `createInvoice` (`src/lib/invoice.ts`) is **bot-only** — reachable only from the Telegram `/invoice` command (`bot.ts`/`intents.ts`). The **web UI cannot generate a numbered invoice at all.**
- The web billing-view (`billing-view.tsx`) only offers a free-text status **dropdown** (Pending/Sent/Overdue/Paid). A web user flips a label; they never get an `INV-YYYYMM-NNNN` number, a due date, or the QBO push that `createInvoice` performs.
- So today: bot users get real invoices; web users get a cosmetic status. That split is the bug P-B closes.

### Scope (build)
1. **Expose invoice generation on the web.** New `POST /api/invoices` (web, role-gated to admin/accountant) that calls the existing `createInvoice(loadRef, orgId)` — reuse it verbatim, do NOT duplicate the numbering/QBO logic. Returns the invoice number + updated financials.
2. **Per-load billing-state badge** in billing-view, derived from existing fields (NO new column needed initially):
   - `invoiceStatus === "Pending"` (or null financials) → **NOT BILLED** (neutral/amber)
   - `invoiceStatus === "Invoiced"` → **INVOICED** (+ show `invoiceNumber`, `dueDate`)
   - `=== "Sent"` → **SENT**
   - `=== "Overdue"` → **OVERDUE** (danger)
   - `=== "Paid"` → **PAID** (success, + `paidDate`)
3. **"Generate Invoice" action** per delivered load in billing-view: button shown when status is Pending/NotBilled and `status === "Delivered"`; calls the new endpoint; on success the row flips to INVOICED with its number. Disabled (with reason tooltip) for non-delivered loads.
4. **Carrier Pay vs Receivables split** on the load/billing row: show `driverPay` (carrier→driver) distinct from `grossRate` (broker→carrier = receivable). Today billing-view shows only grossRate. Label them clearly; both already on Financials, no schema change.
5. **Invoice number + due date visible** on the row once invoiced (currently hidden in the web view though stored).

### Deliberately deferred (NOT in P-B)
- **PDF generation** of the invoice document (Ship.Cars renders a PDF). BillingClerk has no invoice-PDF renderer yet. Flag as a separate follow-up (could use the browse `pdf` path or a React-PDF lib). P-B ships the *state + number + send*, not the rendered PDF.
- **Per-order auto-invoice toggle** (their "auto generated invoice is ON"). Defer — we already auto-key dueDate; a per-load auto-invoice-on-delivery toggle is its own small phase.
- **Void invoice** flow — add later; needs an audit trail + QBO void. P-B is generate + display, not void.

### Schema
- **None required** for the core. All fields exist on `Financials` (invoiceStatus, invoiceNumber, dueDate, paidDate, qboDocId). If we later add a true "NotBilled" enum distinct from "Pending", that's a migration — but derive it in the UI for now (Pending+Delivered = not billed).

### Files
- NEW `src/app/api/invoices/route.ts` (POST → createInvoice; role-gated; withOrg).
- `src/components/billing-view.tsx` — badge column rework + Generate-Invoice action + Carrier Pay/Receivables columns.
- `src/lib/hooks/use-loads.ts` — add a `useGenerateInvoice` mutation (POST /api/invoices, invalidate ['loads']).
- Reuse `src/lib/invoice.ts` untouched.

### Validation
- tsc + build green; invoice.test.ts still passes.
- Live-DB: the delivered load (TMC, $3,300, status Delivered, invoiceStatus Pending) → "Generate Invoice" → becomes INVOICED with an `INV-YYYYMM-0001` number + dueDate (Net-30 from deliveryDate). Verify the number allocates and QBO push is attempted (dormant if QBO off).
- Idempotency: generating twice returns the same number (createInvoice already guards this).

### Smoke test (prod)
1. Billing tab → the delivered TMC load shows a **NOT BILLED** badge + a **Generate Invoice** button.
2. Click it → row flips to **INVOICED**, shows `INV-…` number + due date; toast confirms.
3. Carrier Pay and Receivables show as separate amounts on the row.
4. A non-delivered (Pending) load's Generate button is disabled with a "deliver first" tooltip.
5. Re-generating an already-invoiced load is a no-op (same number, no duplicate).

### Risk / care
- `createInvoice` writes `invoiceStatus="Invoiced"`. The P-wiring AR-rollup change counts everything-not-Paid as owed, so an Invoiced load still shows in AR — correct.
- Don't let the web "Generate Invoice" collide with the bot path — both call the same idempotent `createInvoice`, so they're safe concurrently.

---

## P-C — Days-remaining-to-pay countdown + payment columns

### What Ship.Cars does (observed)
Dashboard **$ PAYMENTS** table: `Order ID | We Owe Broker | Broker Owes Us | Contract Terms | Remaining Days | Payment Type | Status`.
- **Remaining Days** = countdown to the broker-payment due date.
- **Contract Terms** (e.g. "2 business days", "Net 30"), **Payment Type** (ACH/Check).
- Reporting payment fields include: `Rate, Broker Fee, Payment Type, Payment Terms, Actual Payment Method, Payment Status`.

### The BillingClerk gap
- We store `dueDate` but never show **days-remaining** as an urgency signal on the AR/customers view. The dashboard "Overdue" is binary; there's no "due in 5 days" lead time.
- We have `paymentTerms` (string) but no **payment method** captured, and no per-invoice days-remaining column.

### Scope (build)
1. **Days-remaining column** on the Customers & AR screen and/or a per-invoice AR list: for each open invoice, `daysRemaining = dueDay - todayDay` (reuse the exact `dayNumberUTC` math from `cron/billing/route.ts` — same authority, no drift). Render:
   - `> 3` days → muted "due in Nd"
   - `0..3` → amber "due in Nd" / "due today"
   - `< 0` → danger "Nd overdue"
2. **Payment terms + (optional) payment method columns** on the AR view. `paymentTerms` already on Load/Customer. **Payment method**: small schema add — `Financials.paymentMethod String?` (ACH/Check/Zelle/Wire, free text) OR reuse the Settlement.paymentMethod pattern. Decide at build: likely add `Financials.paymentMethod` (one nullable column, one migration + RLS no-op since Financials already governed).
3. **Sort the AR list by days-remaining** (most-urgent first) as an option, complementing the existing most-overdue sort.

### Schema
- Optional: `Financials.paymentMethod String?` (one migration via `prisma migrate diff`, apply with `migrate deploy`; Financials already has orgId + RLS, so no new policy). If we skip payment-method in P-C, **zero schema change** — days-remaining is pure derivation over `dueDate`.

### Files
- `src/lib/customer.ts` (customerARRollup) — add `daysRemaining`/`nextDueDays` to the rollup, or compute per-row in the component from a returned earliest-due date.
- `src/components/customers-section.tsx` — new column + sort.
- Reuse `dayNumberUTC` (lift it to a shared util from cron/billing so both use one impl — avoids the drift class we just fixed).

### Validation
- tsc/build green; customer tests extended for the days-remaining derivation (subset sums / boundary at 0 and 3 days).
- Live-DB: TMC due 2026-07-29 → "due in ~30d"; RPM no due date → blank/"no due date"; the $0 Sent load → its due 2026-07-01 → "due in ~2d" amber.

### Smoke test (prod)
1. Customers/AR → each broker row shows a **days-remaining** chip (muted / amber / red by urgency).
2. A broker past due shows **red "Nd overdue"**; one due soon shows **amber**.
3. (If payment-method shipped) the method column shows ACH/Check where set, blank otherwise.

### Risk / care
- **Reuse one dueDay authority.** The P-wiring audit found a count/amount predicate split; don't reintroduce it — lift `dayNumberUTC` to `src/lib/date-utils.ts` and have cron + UI both import it.

---

## P-D — Custom report builder + saved templates (folds into P4)

### What Ship.Cars does (observed)
`/reporting`: a field-toggle report builder.
- **Filters:** Creation Date range, Delivery Date range, Order Status, Driver, Dispatcher, Trip.
- **Field groups (toggle on/off):** Orders (ID, Status, Creation Date), Vehicle (VIN, Year/Make/Model), Pickup (Contact, Company, Address, Scheduled + Actual Pickup Date, LOT#, Buyer#), Delivery (Contact, Company, Address, Scheduled + Actual Delivery Date), Driver (Name, Phone), Shipper (Company, Contact, Phone, Email, Address), **Payment (Rate, Broker Fee, Payment Type, Payment Terms, Actual Payment Method, Payment Status)**.
- **Save as template** / **Manage templates**; **Sort** by creation/delivery date; **Create Report** (export).

### The BillingClerk gap
- We have fixed reports (Telegram digest) + CSV export (P4 partial). No **user-configurable** report: pick columns, filter, save the config, export.

### Scope (build) — staged, this is the biggest
1. **Field registry:** a typed list of reportable fields over the Load+Financials+Customer+Driver join, grouped (Order / Vehicle / Pickup / Delivery / Driver / Broker / Payment). Each entry: key, label, group, accessor, formatter (money→formatUSD at edge). Single source of truth.
2. **Builder UI** (`/reports` route): checkbox field-picker (grouped, Select/Deselect All), filter row (date ranges on createdAt/deliveryDate, status multi-select, driver filter), sort selector. TanStack-rendered preview table of selected columns.
3. **Run + export:** a `POST /api/reports/run` that takes {fields[], filters, sort}, runs ONE governed withOrg query, returns rows; client renders + offers **CSV export** (and later XLSX). Cap rows / paginate for large sets (the 6k-order scale).
4. **Saved templates:** a `ReportTemplate` model (`orgId, name, config Json, createdBy, createdAt`) + CRUD. "Save as template" persists the field/filter/sort config; "Manage templates" lists/loads/deletes. RLS like every tenant table.
5. **Scheduled email (stretch, can be P-D.2):** daily/weekly/monthly auto-send of a saved template via the existing `sendEmail` rail + a cron route — matches their "automate to receive daily/weekly/monthly reports." Defer if P-D gets large.

### Schema
- NEW `model ReportTemplate { id, orgId, name, config Json, createdBy String?, createdAt, updatedAt; @@index([orgId]) }` + FORCE RLS + `tenant_isolation` policy (P3 pattern). One migration via `prisma migrate diff`, apply with `migrate deploy` BEFORE code deploy. Add to `rls-coverage.test.ts`.
- Map our fields to their **Payment** set: we have Rate(grossRate), Payment Terms; we FOLD broker-fee into netProfit — consider surfacing **Broker Fee** as a derived/explicit field; Payment Method comes from P-C if built; Payment Status = invoiceStatus.

### Files
- NEW `src/lib/report-fields.ts` (the field registry).
- NEW `src/app/reports/page.tsx` + builder components.
- NEW `src/app/api/reports/run/route.ts`, `src/app/api/report-templates/route.ts` (CRUD).
- `prisma/schema.prisma` (ReportTemplate) + migration + rls-coverage test.
- Nav entry in `app-shell.tsx`.

### Validation
- tsc/build green; rls-coverage test includes ReportTemplate; a unit test that a field-set + filter produces the expected column set + row subset.
- Live-DB: build a report (Order ID, Broker, Rate, Payment Status, Delivery Date) filtered to Delivered → returns the 1 delivered load with correct values; export CSV matches.

### Smoke test (prod)
1. New **Reports** nav item → builder loads with grouped field checkboxes + filters.
2. Toggle fields, set a date/status filter → preview table updates to those columns/rows.
3. **Export CSV** → file has exactly the selected columns + filtered rows, money formatted.
4. **Save as template** → reload page → load the template → same config restored.
5. Templates are per-org (RLS) — never leak across tenants.

### Risk / care
- Biggest phase; consider splitting P-D.1 (builder + export, no save) and P-D.2 (templates + schedule) into two deploys so each is smoke-testable.
- Money fields format at the edge (integer cents → formatUSD); never sum formatted strings.
- Large result sets: paginate/cap + `log` what was capped (no silent truncation).

---

## Cross-cutting notes
- **Terminology:** keep car-haul terms (Broker, Load, Carrier Pay, Receivables) — do NOT copy Ship.Cars' "Shipper/Order" labels wholesale where ours differ. (We use Customer/Broker + Load.)
- **Stack:** TanStack + shadcn tables, Recharts charts. Ship.Cars' MUI DataGrid is theirs.
- **Out of charter (NOT building):** load board, negotiations, Trip Builder, AI Voice Agent, driver GPS map, public order-tracking link (maybe much later).
- **Phase-gate:** one P at a time, user smoke-tests each on prod before the next.
