# Driver Settlement Statement — Target Spec (Codex guidance)

**Date:** 2026-07-16 · **Owner directive:** match the professionalism of the QuickManage TMS
weekly statement (reference: `SAIDISLOMKHON_ZAYNABIDDINOV-statement-202623.pdf`, Protean
Services LLC, payroll 2026-23) while adapting every dry-van assumption to **car-haul**
reality. This doc is the single spec; the reference PDF's anatomy is transcribed below so
implementation never needs the file.

**Scope note:** this absorbs and supersedes the Phase D line of
`docs/financial-architecture-audit-2026-07-07.md` (P4 backlog: COD, carry-forward,
per-statement waive). Build them here, as statement features, not separately.

---

## 1. Where we stand (audited 2026-07-16)

The engine is strong — status lifecycle (Draft→Finalized→Paid/Voided, void+reissue,
partial-unique per driver+period), snapshot `SettlementLine`s, plan amortization with
remainder-absorbing last installment, `RecurringDeduction` flat+perMile, race-hardened
finalize, PDF (`@react-pdf/renderer`) + email + Telegram delivery with idempotent resend,
YTD computed from finalized statements. The rendered document
(`src/components/statement-document.tsx` + `src/lib/pdf/statement-pdf.tsx`, VM from
`src/lib/statement-read.ts` / `src/lib/statement.ts`) already follows the QuickManage
section order.

What's missing is **car-haul substance on the page** and the three absent behaviors
(COD netting, carry-forward ledger, per-statement waive).

## 2. Reference anatomy (QuickManage) → keep / adapt / skip

| # | QuickManage section | Verdict for car-haul |
|---|---|---|
| 1 | Header: driver identity + address, "Owner Operator/Solo", "Percent 90%", Truck badge; company block with logo, USDOT, phone | **Keep.** We have all fields. ADD: company logo + USDOT/MC to `OrgConfig`; we already render name/address/phone. |
| 2 | YTD block: Gross / Payout / **Net Pay** (3 figures) | **Keep + fix.** We show 2 (Gross, Payout). Add YTD Net Pay = payout after ALL deductions incl. COD netting; once carry-forward exists, Payout(cash paid) ≠ Net Pay(earned) diverge meaningfully. |
| 3 | Meta strip: Statement #, Payroll ID, Work Period, Total Trips, Deadhead/Loaded/Total Miles | **Keep, demote miles.** We have Statement#/PayrollID/Period/Trips/Miles. Car-haul: miles are sparse (`distanceMiles` optional) — keep Total Miles with the existing coverage note, ADD **Total Vehicles** (the car-haul unit of work). Skip deadhead/loaded split — no data source, dry-van concept. |
| 4 | Money rail: Trip Gross → Earning → Fuel → Deductions → **Payout** | **Keep + extend.** Ours: Gross → Earning → Recurring → Deductions → Payout. New rail (§4). No Fuel line unless owner approves fuel-card import (§7 Q1). |
| 5 | Trips table: trip#+order ref, origin/dest with date+time+TZ, DHD/LDD, gross + $/mi, contract %, net | **Adapt hard — this is the car-haul core.** Per-trip rows must carry **vehicles** (see §4 layout). $/mi becomes secondary (render only when miles exist); per-trip contract % kept (supports mid-year % changes historically). |
| 6 | Fuel Transactions table (qty/DEF/fees/discount/pay) | **Skip for v1.** No fuel-card data exists in TMS. Owner decision Q1 before anyone builds this. |
| 7 | Other Deductions: Description, Type badge, Date, Total, "Split/2" charge, Remaining Balance | **Keep — we're close.** Ours lacks: Type badge, date, the "Split/K" installment notation. Cosmetic upgrades to existing plan-draw rendering. |
| 8 | Recurring Deductions: description, Operation Days, composite Truck Charge (flat $900 + mileage $388.20 = $1,288.20) | **Keep.** Our `RecurringDeduction` already models flat+perMile — render the decomposition like QuickManage does (base + `{miles} mi / ${perMileTotal}`), plus category badge. "Operation Days" = 7 constant while weekly; render from period length. |

## 3. Car-haul sections QuickManage does NOT have (our differentiators)

1. **Vehicles under each trip row.** Statement joins P6 `Vehicle` via
   `assignedLoadId` (currently NOT read by `statement-read.ts`): render per vehicle —
   `YMM (vehicleInfo)` + VIN (full raw VIN; it's the industry identity) + lot # when
   present. Split orders show only THIS load's assigned vehicles and its
   **allocated** gross (`LoadCompensation.allocatedGrossCents`) — never the order total.
2. **COD Collected section + netting (absorbs P4 COD auto-advance) — POLICY IS
   CONFIGURABLE, not hardcoded.** Car-haul COD: driver collects the balance
   (cash/Zelle/cashier's check) at delivery. How that nets against payout varies by
   carrier — do NOT bake one formula in. Implement a **per-org COD settlement policy**
   (OrgConfig), overridable **per driver** (contract-level), overridable **per line** at
   Draft time:
   - `off` — COD loads settle like BILL loads; no netting (today's behavior, the
     migration default so existing orgs see zero change).
   - `full` — deduct the full COD amount the driver collected; driver's % earning on
     the load stays in the trips table (driver pocketed the whole balance, company
     recovers it, then owes his share).
   - `companyShare` — deduct only the company's cut (driver keeps his % of the cash
     directly; only the company's portion is recovered).
   - Per-line at Draft: dispatcher can zero/adjust any proposed `cod-collected` line
     (driver didn't collect / office collected / partial) — the policy generates
     PROPOSALS, the human confirms; nothing auto-finalizes.
   For each `paymentMethod="COD"` load in the period the policy proposes a line kind
   **`cod-collected`** rendered in a separate "COD Collected by Driver" section. The
   statement prints which policy applied (e.g. "COD policy: full recovery") so drivers
   reading the PDF understand the math.
3. **Claims/damage chargebacks.** `Load.claimCents` exists; propose a
   `deduction`-kind line at Draft when a period load carries a claim (dispatcher
   confirms/edits/removes — NEVER auto-finalized; C-2: server must allow removal, the
   proposal is a suggestion).
4. **Carry-forward ledger (absorbs P4).** Persist `openingBalanceCents` on
   `Settlement` (signed). Finalize computes `closingBalance = openingBalance + payable`;
   next statement for that driver seeds its opening from the latest finalized/paid
   closing. Render: "Previous Balance" line in the money rail + closing balance under
   Payout. Payout (cash) = max(0, closing); negative closing rolls. One-time backfill: 0.
5. **Per-statement waive (absorbs P4).** Draft UI can waive a recurring charge for
   this statement only; render struck-through with "waived" note (transparency, like
   QuickManage's visible $0.00 remaining rows).

## 4. Target document layout

```
┌ Driver block          ┊ Company block (logo, USDOT/MC, phone) ┐
│ name/address/type/    ┊ YTD Gross · YTD Payout · YTD Net Pay  │
│ percent/truck badge   ┊                                        │
├ Meta: Statement# · Payroll ID · Work Period · Trips · Vehicles · Miles* ┤
├ Money rail (right):   Trip Gross                                        │
│                       Earning (driver %)                                │
│                       COD Collected by Driver   (−, danger)             │
│                       Other Deductions          (−, danger)             │
│                       Recurring Deductions      (−, danger)             │
│                       Previous Balance          (±)                     │
│                       ── Payout (bold)  ·  Balance Forward (if ≠ 0)     │
├ TRIPS: trip# / order-ref │ origin+pickup dt │ dest+delivery dt │        │
│        vehicles: YMM · VIN · lot (one sub-row per vehicle)     │        │
│        gross ($/mi only if miles) │ contract % │ net           │ totals │
├ COD COLLECTED: load · delivered · method · amount · collected? │ totals │
├ OTHER DEDUCTIONS: desc · type badge · date · total · Split/K · remaining│
├ RECURRING: desc · category badge · days · decomposition · charge│ totals│
└ footer: generated date · statement immutable note · page N/M            ┘
```
`*` miles cell keeps the existing "N of M loads carry miles" honesty note.

## 5. Implementation plan (3 PRs, each independently shippable)

**PR-1 — document fidelity (no schema change).**
Vehicles join into `statement-read.ts` + both renderers (web + react-pdf); YTD Net Pay;
Total Vehicles; per-trip $/mi conditional; Split/K notation + type badges + dates on
plan draws; recurring decomposition + category badge; org logo/USDOT (OrgConfig JSON —
follow the existing org-branding print-doc pattern from Phase 7). Snapshot vehicles into
the line or VM at finalize-read time consistently: **a voided vehicle must still render
on an already-finalized statement** — statements are immutable history; read vehicles
with the same as-of semantics as the snapshotted line amounts (join must not filter
`voidedAt` for finalized statements).

**PR-2 — COD collected + claims proposals.** New line kind `cod-collected`,
claim-chargeback as `deduction` with loadId. COD policy config: org-level setting
(default `off` — zero behavior change on deploy) + per-driver override + per-line Draft
adjustment; resolution order line > driver > org. Settings UI for org + driver policy,
role-gated server-side (C-2). Applied policy snapshotted onto the statement at finalize
— a later policy change must not rewrite history. Statement section + rail line. TMA
settlement view gains the COD section (drivers WILL dispute from the phone).

**PR-3 — carry-forward ledger + waive.** `Settlement.openingBalanceCents` +
`closingBalanceCents` (both snapshots, stamped at finalize inside the existing
finalize transaction/lock); seed-from-previous under `FOR UPDATE` on the driver's
latest finalized statement (two concurrent finalizes for one driver must serialize —
extend `settlement-races.spec.ts`); waive = per-statement suppression flag on the
generated recurring line, struck-through render.

## 6. Invariants & defect classes (non-negotiable)

- Integer cents via `src/lib/money.ts` everywhere; line `amountCents` stays
  positive-magnitude with sign implied by `kind` — extend `kind`, don't add signed
  amounts (C-5).
- Finalized statements are immutable: new sections must come from snapshotted lines or
  as-of reads, never live joins that drift after finalize (the settled-load-edit guard
  P0-1 lesson).
- Server-side enforcement for every new rule — waive, COD override, claim removal are
  role-gated API operations, not UI hiding (C-2).
- Web doc and react-pdf doc consume the SAME VM (`buildStatementViewModel`); never
  fork logic between them. TMA view is a projection of the same VM.
- All statement mutations invalidate settlements + weekly-delivery + TMA query keys (C-4).
- QBO Bill push (`qboBillId`) must keep matching the payout after COD/carry-forward
  change the number — adversarial review required (money class → Opus).
- E2e: fixture cleanup via `deleteLoadsWithMirrors` (P6); add a statement e2e — finalize
  a 2-load week with 1 COD load + 1 plan draw + carry-forward, assert PDF totals.

## 7. Owner decisions required BEFORE PR-2/PR-3

- **Q1 Fuel section:** skip forever (owner-ops fuel themselves), or plan a fuel-card
  (EFS/WEX) import later? v1 ships without it either way.
- **Q2 COD policy defaults:** the mechanism ships configurable (`off`/`full`/
  `companyShare`, org → driver → line resolution; see §3.2) — the only decision is what
  YOUR org's setting should be after deploy, and which drivers (if any) need a
  different override. No code depends on this answer; it's a settings value.
- **Q3 Claims:** auto-propose chargebacks from `claimCents`, or manual-only lines?
- **Q4 Balance forward vs payout:** when closing balance is positive but small, pay out
  fully every week (current implicit behavior) or allow hold-to-threshold? (Default:
  pay fully; hold is out of scope unless asked.)

## 8. Verification gate (per repo standard)

tsc · lint · vitest (statement.ts/settlement.ts units for every new math path — COD
netting, carry-forward chaining, waive) · build · e2e statement journey · **live-DB
measurement**: regenerate one real historical statement pre/post PR-1 and diff totals to
the cent (must be identical — PR-1 is render-only) · Opus adversarial review on PR-2/3
(money) · owner smoke: finalize + email + Telegram + print one real weekly statement.
