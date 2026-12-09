# Financial Architecture Audit — 2026-07-07

**Method:** 6 parallel read-only auditors (data model · write paths · QBO · reporting
truth · settlements · ingestion), every claim file:line-cited, followed by an
independent adversarial verify pass on the 25 most consequential weakness claims.
**Verdict: 25/25 CONFIRMED, 0 refuted.** This doc is the owner-approval gate — no
build work starts until the phasing below is signed off.

---

## 1. What is genuinely strong (preserve, don't re-litigate)

- **Cents discipline is airtight.** Every money column is `Int` cents; every schema
  `Float` carries a documented non-money rationale. No rounding-policy bypass found
  in 18 `Math.round` call sites. `settle()`/`settleManual()` throw on bad money at
  real write boundaries; `netProfit` is derived, never independently written, so
  `gross = driverPay + netProfit` holds by construction (`money.ts:150-187`).
- **Settlement engine is race-hardened for real.** `FOR UPDATE` row locks on
  transition, atomic load-claim with rollback on count mismatch, partial-unique
  void-reissue index, and e2e tests that exercise the actual races
  (`settlement-races.spec.ts`). Server-enforced state machine — a Finalized/Paid
  statement cannot be edited via either endpoint.
- **QBO plumbing is production-grade for the one job it does.** Three-layer token
  refresh race protection (single-flight → CAS → adopt-winner), three-layer
  idempotent invoice push (qboDocId short-circuit → adopt-by-DocNumber → Intuit
  requestid), conservative paid predicate that rejects voids/credits, HMAC+nonce
  OAuth state.
- **Provenance on AR:** every Load traces to its source document
  (`sourceDocumentKey` + `contentHash`); `paymentReference` separates the payer's
  remittance ref from our invoice number.
- **Reporting shares single authorities** for day math (`dayNumberUTC`), the
  open-invoice predicate (`invoiceStatus !== "Paid"`), and aging buckets — with
  documented past fixes proving the team hunts divergence.
- **Bot ingestion is a real queue** (backoff+jitter, stale reaper, three
  independent idempotency keys), not a script.

## 2. Confirmed weaknesses, ranked by money risk

### P0 — live money-integrity defects (fix before any feature work)

| # | Defect | Evidence | Blast radius |
|---|---|---|---|
| P0-1 | **Settled-load edit corrupts payroll history**: `PUT /api/loads` recomputes `driverPay` unconditionally — no check of `settledOnSettlementId` | `loads/route.ts:340-455`; zero grep hits for the guard | A rate edit on a settled load silently makes the stored statement disagree with its own lines. SettlementLine snapshots survive, but Load↔Statement reconciliation breaks |
| P0-2 | **Factoring short-pay hole**: `qboInvoiceLooksPaid` requires `Balance === 0`; RPM QuickPay pays 94% | `invoice-sync.ts:290-294`; no short-pay logic anywhere in `src/lib` | Every factored invoice stays "unpaid" in QBO sync forever — the exact class the $118k reconciliation just cleaned up |
| P0-3 | **Web mark-Paid structurally cannot set `paidDate`**: PUT schema has exactly 4 keys, no paidDate | `validation.ts:329-336`, route comment corroborates | Hand-marked-Paid rows keep `paidDate: null` → date-keyed reports undercount collections (source of the 208-row mismatch found 07-07) |
| P0-4 | **Telegram `paid:` double-tap re-stamps `paidDate`**: no `paidDate: null` idempotency predicate in the updateMany | `bot.ts:252-257` | Replay/double-tap silently rewrites payment dates (C-7) |

### P1 — audit-trail gaps (accountant cannot reconstruct who/why)

Confirmed zero `logAction` in: invoice generation (`invoice.ts` — invoice number
allocation untraceable), QBO auto-mark-paid (`invoice-sync.ts` — a robot flips
money state with no trail), Telegram `paid:`/`snooze:` callbacks (no actor
linkage), and the retention cron (whose header *claims* it audits its own purge —
it doesn't). One PR: thread `logAction` through all four, with actor = "qbo-sync"
/ telegram user / cron.

### P2 — accounting architecture (the QBO answer)

Confirmed absences: **no Expense entity, no Vendor entity, no Truck dimension, no
fiscal-period lock, QBO is AR-only** (`src/lib/qbo/` = 4 files, no
Bill/Vendor/Class push). `RecurringDeduction` income (ELD/insurance charged to
drivers) is invisible to every P&L rollup — free-text description, no category,
never touches company-level numbers. `claimCents` is dead scaffolding (1 grep hit
= its own definition).

**Architecture decision (recommended, needs owner sign-off):** TMS owns what it
witnesses — revenue, driver pay, per-load economics — and pushes BOTH sides to
QBO. QBO owns company operating expenses via its native bank feeds/vendor bills.
We do NOT build expense-capture UI in the TMS (rebuilding QBO badly); we DO build:

- **P2-1: Settlements → QBO** — Driver ⇒ QBO Vendor (1099-flagged); finalized
  statement ⇒ QBO Bill (pay + itemized deductions). Makes January 1099s a report.
- **P2-2: Class tagging** — driver Class on both invoice and bill push ⇒ per-driver
  P&L natively in QBO. Trucks enter as Classes too (no TMS Truck entity yet).
- **P2-3: RecurringDeduction category enum** (Insurance/ELD/Parking/TruckCharge/
  Admin/Other) so charged-back income is queryable and lands on the QBO Bill as
  distinct lines.
- **P2-4: qboStatus=Error dead-letter view + retry backoff** (rows currently retry
  forever, invisible — `sync-qbo/route.ts:83`; ItemRef cache has no clear path).

### P3 — reporting truth

- Two "overdue" definitions render on the same dashboard page undistinguished
  (31+-day aging at `page.tsx:467` vs 1+-day past-due call list at `:503`);
  Customers/AR "Past due" column reuses the ambiguous term with no tooltip.
  `invoiceStatus: "Overdue"` is never system-written — it's a manual label wearing
  a system-sounding name. Fix: one rename+tooltip pass, and either auto-derive the
  Overdue status in the billing cron or retire the label.
- **No point-in-time reconstruction** (`asOf` exists only as a comment admitting
  the gap). An accountant cannot ask "AR aging as of Dec 31." Cheapest correct
  fix: monthly `ArSnapshot` rows written by the existing cron; full temporal
  modeling is overkill.
- Report builder is row-level only (no groupBy/sum) — year-end still needs Excel
  for "revenue by month by customer."

### P4 — settlements backlog (from Drivers Pay.xlsx review, all confirmed absent in code)

COD auto-advance (propose advance lines from COD loads delivered in period) ·
negative-payable carry-forward (computed, surfaced, then dropped — nothing links
statements) · per-statement waive of a recurring charge · `RecurringDeduction`
frequency semantics (charges once per statement regardless of period length —
correct only while settlements stay weekly).

### P5 — ingestion (T0 roadmap distance)

`IngestionJob` is Telegram-coupled (fileId/chatId required, telegram-hardcoded
download); `IngestionLog` is write-only (nothing ever reads it); web upload path
writes no ingestion record; `paymentReference` has **no write path in the app**
(populated only by the one-off ops script); zero remittance-adapter code exists.
The T0 "continuous evidence ledger" needs: source-agnostic job envelope, a
RemittanceRecord table, and per-payer adapters — a phase of its own, sized after
P0–P2 land.

## 3. Proposed build order

| Phase | Content | Size | Risk class |
|---|---|---|---|
| **A (now)** | P0-1..4 as one hardening PR (guard, fee-tolerance short-pay, paidDate on web path, idempotent bot callback) + P1 audit-trail PR | 2 PRs | money/auth → Opus builders + adversarial review |
| **B** | P2-1 settlements→QBO bills + vendors; P2-2 classes; P2-3 category enum; P2-4 dead-letter | 3-4 PRs | money/integration → Opus + adversarial |
| **C** | P3 reporting truth (labels, ArSnapshot, report aggregation) | 2 PRs | medium |
| **D** | P4 settlements UX (COD/carry-forward/waive) | 2 PRs | medium |
| **E** | P5 T0 adapter fleet | own planning doc | large |

Phase A alone closes every currently-bleeding defect. B delivers the year-end
answer (both sides of the books in QBO, 1099s, cost centers). C makes what
owners/accountants see trustworthy and dated. D/E are product depth.

## 4. Owner decisions (2026-07-07 — APPROVED, do not re-litigate)

1. **Expenses split approved**, extended with **P2-5: expense read-back** — the
   sync cron pulls QBO's ProfitAndLoss report API (by account + Class, date-ranged)
   into a read-only per-period cache table; TMS dashboards then show true net P&L
   (revenue + driver pay from TMS, operating expenses from QBO). No expense-capture
   UI in TMS, ever.
2. **Trucks as QBO Classes — now.** No TMS Truck entity unless per-truck economics
   must move in-app later.
3. **Phase order A→E approved as written.**

**QBO plan-tier prerequisite (checked 2026-07-07):** API access exists on all QBO
tiers, but entity availability mirrors the plan. Invoice push/read-back (live
today) = any tier. P2-1 Bills+Vendors = **Essentials+**. P2-2 Classes and
by-Class P&L (P2-5) = **Plus**. Target tier for Phase B: **QBO Plus** — verify the
subscription before Phase B starts; Phase A has no tier dependency.
