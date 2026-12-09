# Billing Reconciliation Audit + AI Agent Roadmap

**Date:** 2026-07-06
**Author:** Claude (Opus 4.8) with owner (Umid)
**Scope:** Full payment reconciliation of the JKX billing spreadsheet against bank statements, Gmail remittances, and the TriumphPay portal; the resulting production TMS changes; and a roadmap for automating billing with a fleet-of-adapters agent.

> Living artifact (visual): https://claude.ai/code/artifact/f9be5c70-0fdd-4b86-8096-a6313c6d86bb
> Reconciliation explorers: `~/Downloads/JKX/JKX_Reconciliation_Explorer.html`, `JKX_NO_loads_Explorer.html`

> **Transport update (2026-08-19):** the read-only mailbox method described in this historical
> audit is retired. Production mail intake is Gmail OAuth API only (`users.watch` → Pub/Sub →
> `history.list` → `messages.get(format=raw)`); there is no app-password fallback.

---

## 1. What was done

Owner asked: from bank statements + Gmail + `Bill 2026 Updated (2).xlsx`, determine which bills are paid vs pending, deliver one clean XLS with evidence per row. It grew into a full audit + production TMS correction.

### Deliverables produced (in `~/Downloads/JKX/`)
- **`NO_loads_reconciled.xlsx`** — the 455 col-F "No" (unpaid) loads, each tagged ALREADY PAID / BANK LUMP / STILL UNPAID with source citation. One sheet + by-payer tab.
- **`JKX_Payment_Reconciliation.xlsx`** — full 3,172-load workbook, 8 tabs (READ ME, PRIORITY, NO-but-PAID, All Loads, PAID, PENDING, REVIEW, Payer summary).
- **`JKX_Reconciliation_Explorer.html`** + published artifact — drillable full view, per-load evidence embedded (parsed source text, no Gmail needed to verify).
- **`JKX_NO_loads_Explorer.html`** + published artifact — drillable NO-loads view.

### Headline findings (bill's own Received column was wrong BOTH ways)
- **331 loads marked "No"/unpaid were actually PAID** — ~$158k already collected but not booked.
- **38 loads marked "Paid" had no payment evidence anywhere.**
- **63 loads genuinely unpaid** = the real chase list (~$34k), led by Acertus, JS, PAL.
- **2,400 loads PAID with a source document** ($1.02M proven), 352 bank-lump likely, ~420 unknown/out-of-window.

### Data sources & method (all read-only until explicitly approved)
- **Bank:** 6 Bank of America eStatements Jan–Jun 2026 → 466 deposit lines, broker-normalized, each citing source file + page.
- **Gmail:** the historical audit used a one-off, read-only app-password collector whose credentials were deleted after every use. That collector is retired; the product now uses only each organization’s connected Gmail OAuth/API mailbox. Nine per-load payment sources were parsed for this audit (see §3).
- **TriumphPay (RPM):** pulled live via a **headed `/browse` session** — owner logs in, agent drives the authenticated tab. Invoices tab with `?pageSize=500`; `Ref#` = bill order id.
- **Match key:** load id (with `10`-prefix normalization), cross-checked against **broker** and **amount** (see L2).

### Production TMS changes applied (all snapshot → staged → verified → reversible)
The TMS is the BillingClerk app DB (Neon). It holds **1,271 loads** (a fresh seed created Jun 30–Jul 4), of which only **968 of the 3,172 audit loads matched**. Join key = `Load.loadNumber` (= broker order id). Payment truth = `Financials.paidDate` + `invoiceStatus`.

1. **116 MARK_PAID** — bill=No but audit *proved* paid; verified on load-id + broker + amount; 0 settlements / 0 QBO impact. Marked Paid via the real transition (`{invoiceStatus:"Paid", paidDate}`, matching `telegram/bot.ts:253`).
2. **38 UN-PAY** — bill=No + audit found no evidence → cleared the TMS's optimistic `paidDate`. Owner rule: **bill col-F "No" is truth for unpaid.** (Auto-mode classifier correctly blocked the first attempt because a rule statement ≠ explicit go; re-approved.)
3. **dueDate backfill on all 1,271** (was 175) — via the app's own `calculateDueDate(deliveryDate, paymentTerms)`. Note: `paymentTerms` is a routing label ("Bill/Ready"), not net-day terms, so all default to net 30.
4. **New column `Financials.paymentReference`** — migration `20260706212025_add_payment_reference` (PR #158), backfilled **747 loads** with the payer's remittance ref (Manheim pay#, Syngin VENDPYMT#, TriumphPay Ref#, etc.).
5. **UI surface** (PR #159) — paymentReference now shows in the billing view (below the invoice number) + a new "Payment ref" column in the customer drill-down drawer.

**Deliberately NOT faked:** `invoiceNumber` / `invoicedAt` / `sentAt` (all null) — historical lifecycle stamps; faking them corrupts billing-lag metrics (the code explicitly warns).

### Rollback capability (ops scripts in session scratchpad, not committed)
`_tms_apply.js`, `_tms_unpay.js`, `_backfill_duedate.js`, `_backfill_payref.js` — each has `snapshot | apply | verify | rollback` modes; rollback state in `/tmp/*_rollback.json`.

### PRs shipped
- **#158** — `feat(financials): add paymentReference` (schema + migration + backfill). Merged, deployed to prod.
- **#159** — `feat(billing): surface paymentReference in billing view + drill-down`. Merged, deployed.
- Full local gate green on both (tsc / lint 0-err / 738 tests / build / **live-DB RLS coverage**). CI `verify` was red for **billing reasons only** (GitHub Actions account blocked), not code — merged on the green local gate with owner approval.

---

## 2. Seven learnings (the design spec for any billing agent)

Each is a constraint the audit hit head-on — not aspirational.

**L1 — Every payer speaks a different dialect.** Payment truth lives in the *payer's* document, and no two look alike: Manheim = Cox CSV, Syngin = VENDPYMT PDF, Montway/CarsArrive/Acertus/ACV/Carpool = differently-shaped HTML tables, RPM = TriumphPay portal (no email, login-gated), Anew/Sherpa/TurnTime = free text. **→ The agent is a fleet of per-payer adapters behind one reconciliation core, not one model asked to "read the email."**

**L2 — The join key is dirty; match on three signals.** Load ids collide and mutate: Manheim/Syngin prepend `10`, RPM uses `31528-71487`, the bill splits one load into two rows, ids get reused across brokers. Id-alone produced false hits. **→ A match is load-id + broker + amount, all three. Five broker-mismatches were caught exactly here.**

**L3 — "No evidence" is not "unpaid."** Evidence had a window (6 months of bank + emails on file). A load paid by check / cash / pre-window shows as no-evidence, not unpaid. **→ Separate proof-of-nonpayment from absence-of-proof; never auto-reverse a payment on absence alone.**

**L4 — Bank deposits confirm the payer, not the load.** Deposits are lump sums with no load id in the memo. Sum-matching a $3,900 deposit back to specific loads yielded 18 clean matches of 350 attempts. **→ Bank = corroborating payer-level signal; per-load truth = the remittance parser.**

**L5 — Three datasets, none canonical alone.** Bill = 3,172 loads, TMS = 1,271, only 968 overlap, bank = a third universe; each partly right, partly stale. **→ Continuously reconcile across sources; record provenance per field; never anoint one system as truth.**

**L6 — The write path is where the danger is.** Marking paid isn't one column: the web form flips status but forgets paidDate (the bot does it right); downstream a payment can trigger QBO sync + settlement math. **→ Write only through the real payment transition (the bot's path), never raw SQL; check blast radius first.**

**L7 — Reversibility is the license to act.** Every prod change was snapshotted → applied in a small batch → verified against the live DB → left with a one-command rollback. **→ Every autonomous write ships with snapshot + staged apply + rollback. No reversibility, no autonomy.**

---

## 3. Payer adapter coverage (mostly already built as parsers)

| Payer | Source format | Per-load id? | Automation readiness |
|---|---|---|---|
| Manheim / Ready | Cox "Supplier Details Letter" CSV | yes — pay# + load id + VIN | **T2 now** |
| Syngin | `VENDPYMT` PDF attachment (table) | yes | **T2 now** |
| RPM | TriumphPay portal (Invoices tab) | yes — `Ref#`, **net of 6% QuickPay fee**; bill splits 1 load→2 rows summing to 1 invoice | **T2 · portal login** |
| CarsArrive / Acertus / ACV | HTML payment voucher (newline-sep cells) | yes — order id + VIN | **T2 now** |
| Montway / Carpool | HTML / "Payment processed for Order #" email | yes — order # | **T2 now** |
| Anew / Sherpa / TurnTime | free-text email ("payment was sent on 8/22") | partial — regex | **T1 · low volume** |
| Bank (BofA) | statement PDF | no — lump sum | payer-level corroboration only |

**Parser gotchas discovered:** HTML email cells are newline-separated, not inline `|`. ACV older (2024) vouchers omit the Order ID (VIN only) → unmatchable. Syngin has a second id namespace (`129xxxxx`) absent from the PDFs. Manheim bill rows with blank Order ID can't be matched.

---

## 4. The agent: five tiers, watching → acting

Automation earns trust one tier at a time. Each is a shippable stage; promote only when the prior tier's confidence holds. The human moves from doing → approving → spot-auditing.

- **T0 — Ingest & watch** *(agent proposes · human does)* — per-payer adapters pull every remittance into one normalized ledger (load id, amount, date, source doc). Read-only; builds the evidence base + a live "paid vs booked" diff. **Ships first — this is the audit made continuous, zero risk.**
- **T1 — Reconcile & flag** *(agent proposes · human does)* — three-signal matching produces a ranked worklist (proven-paid to book / genuinely-unpaid to chase / disagreements to review), each cited. **The 331 already-paid + 63 to-chase came from this.**
- **T2 — Book the high-confidence** *(agent acts · human approves batch)* — where load-id + broker + amount all agree with a remittance and blast radius is clean, mark paid via the real transition + write the payment ref. Human approves the batch, not each row. **The 116 mark-paids were this, done once by hand.**
- **T3 — Invoice & dun on schedule** *(agent acts · human spot-audits)* — delivered-and-unbilled loads invoiced + emailed on terms; overdue AR gets a dunning sequence tuned to each broker's real pay behavior (known from T0). **Closes delivery → invoice → collection.**
- **T4 — Close the month** *(agent acts · human reviews report)* — continuous reconciliation across bill / TMS / bank / QBO; AR aging kept honest; a monthly close packet (collected / outstanding / disputed / write-off candidates) assembled with evidence. **Billing runs itself and reports to you.**

### Human-in-loop, permanently (never leaves a person, at any tier)
1. **Reversing a payment** (paid → unpaid). Absence of evidence ≠ proof of nonpayment.
2. **Amount disagreements** (short-pay, factoring fee, split) — a person decides before the books move.
3. **New payer, first payment** — an unseen remittance format is parsed to a draft, reviewed once, then its adapter is trusted.
4. **Write-offs & disputes** — deciding a receivable is uncollectable is a business call.

---

## 5. Operating principles (make it safe to run)

1. **Three signals or no match** — load id + broker + amount all agree, or it isn't a match.
2. **Proof moves money; absence never does** — book on positive evidence, only *flag* on its lack.
3. **Write through the real transition** — same path a careful human uses, never raw SQL, so QBO + settlements stay consistent.
4. **Every write is reversible** — snapshot → small batch → verify against live → rollback ready.
5. **Provenance on every field** — each paid mark carries its source document so any number re-opens months later.
6. **Escalate the ambiguous, automate the certain** — proven tier runs itself; disagreements / reversals / first-of-a-kind reach a person.

---

## 6. TMS schema facts worth remembering

- `Load.loadNumber` = the broker's order id (the join key to external remittances). `Load.vin` present but VIN mostly null in this dataset.
- `Financials`: `loadId` (unique), `grossRate`/`driverPay`/`netProfit` (integer cents), `invoiceStatus` (Pending/Invoiced/Sent/Overdue/Paid), `dueDate`, `invoiceNumber` (our outgoing invoice — all NULL in current data), `paidDate`, `invoicedAt`/`sentAt` (lifecycle stamps), `qboDocId`/`qboStatus` (QBO sync), and now **`paymentReference`** (payer's remittance doc #).
- Payment transition authority: `src/lib/telegram/bot.ts` writes `{invoiceStatus:"Paid", paidDate:new Date()}`; the web PUT (`src/app/api/loads/route.ts`) flips status but does NOT set paidDate (a known gap). QBO sync (`src/lib/qbo/invoice-sync.ts`) also sets both when QBO reports paid.
- Due-date authority: `src/lib/date-utils.ts calculateDueDate(refDate, terms)` — business-days / COD / quick-pay / Net-X, default net 30.
- RLS: every `orgId` table is FORCE RLS + tenant_isolation (`rls-coverage.test.ts`, green against live DB after the new column).

---

## 7. Open items / next steps

- **Turn one-time parsers into a standing T0 pipeline** — the adapters exist as scripts; they need to run continuously against the mailbox + portal.
- **RESEND_FROM env** still a deploy TODO (from the Phase 1a launch gate) for real from-address on auto-emails — prerequisite for T3 dunning.
- **RPM refs not in TriumphPay** (7 loads) + Syngin `129xxxxx` namespace + ACV blank-order-id vouchers = the residual bank-lump tail; genuinely unmatchable per-load without new sources.
- **CI billing block** — GitHub Actions `verify` can't run until the account billing is resolved; gates are green locally.
- **Ops scripts** (`_tms_*.js`, `_backfill_*.js`) live in session scratchpad with rollback capability — remove once the TMS changes are confirmed correct in the UI.

---

## 8. Correction pass (2026-07-07) — what the audit missed, fixed against human-verified truth

The owner's colleague manually re-reviewed the 455 NO-loads workbook and produced
`NO_loads_reconciled UPDATED 07.06.xlsx` — 67 outcomes flipped (29 STILL-UNPAID→PAID,
27 BANK-LUMP→PAID, 11 BANK-LUMP→UNPAID). Declared ground truth: **the sheet wins.**

### What was applied (all snapshot → verify → rollback-ready, read-only until approved)
- **230 distinct loads marked Paid — $118,843.45 booked.** Provenance recorded per row:
  179 AUDIT-EVIDENCE ($93.8k — audit had proof but the conservative 116-batch never booked
  them) + 54 COLLEAGUE-VOUCHED ($26.6k — no document; booked on his word, paidDate
  2026-07-07, no paymentReference, reversible as a group).
- **15 ghost paidDates cleared** on sheet-confirmed STILL-UNPAID loads — optimistic seed
  dates that made ~$12k of chase money look collected in any date-keyed report.
- **Post-state (live-verified): buckets a/b = 0** — sheet and TMS agree on 100% of
  matchable loads. Billing view: Paid 1,195 / $580,182.49 · open AR 76 / $40,197.80.
- **Held, not booked**: 3 split-row amount conflicts (Acertus 17071265 $200-vs-$120.10;
  Manheim 10575115856 + 10575111367, each a $100 second row against an already-paid $300
  load) + 3 date/status oddities with no sheet verdict (NULL-loadNumber Ready Logistics
  Paid-without-date; VIN-keyed MB of Lancaster; Acertus 17407307 outside the NO universe).

### Lessons the first audit earns (L8–L11)
- **L8 — Paper checks are invisible to every adapter.** A payer who mails checks produces
  no email, no per-load bank line. 54 human-vouched rows were largely this + unparsed
  payer formats (RoadRunner, Hyman Bros, CRC, Valley Ford had no adapter at all).
  → NO_EVIDENCE must never be reported as "unpaid"; it is a *worklist for a human*, and
  the T0 ledger needs a check/manual-payment entry path.
- **L9 — Bank-lump rows get resolved by people, not sums.** 38 of 42 lump rows the audit
  punted on, the colleague settled by hand (27 paid / 11 unpaid). Sum-matching stays a
  hint, never a verdict.
- **L10 — Conservative booking creates its own discrepancy.** Booking 116 of 350
  proven-paid was safe, but the unbooked $94k *was* the "TMS doesn't match the audit"
  complaint. If evidence is strong enough to report, book it (with provenance) or state
  loudly that it awaits booking.
- **L11 — The bill duplicates rows; dedupe by DB load, not sheet row.** 3 pure double
  listings (RPM 31528-71487, Manheim 10596978735, Carpool 275468) would double-book if
  applied per sheet row. Sheet-side sums overstate by the duplicates ($1,602 here).

### Residual (unchanged facts)
- TMS holds 1,271 of the bill's 3,172 loads; 60 sheet rows have no TMS load (import = a
  separate decision). The 42 sheet-confirmed STILL-UNPAID (~$20k, Acertus/JS/PAL-led)
  are the real chase list.
