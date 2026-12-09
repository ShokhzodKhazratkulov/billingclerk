# QuickManage gap scorecard — 2026-09-07 re-read

### `docs/QUICKMANAGE_SCORECARD_GAPS_2026-09-07.md` — companion to `docs/QUICKMANAGE_REFERENCE.md` §4 and `docs/QUICKMANAGE_IMPLEMENTATION_PLAN.md`

**Question answered:** ten days after the QuickManage audit (2026-08-28) and after Waves A, B and C
merged, which of the Critical/High rows where Haulspan was ABSENT or PARTIAL are closed, which are still
open, why the open ones stayed open, and what a Wave D that closes them would contain.

**One-line answer:** Safety closed 6 of 9, Accounting 2 of 5, Fleet 2 of 7. Fleet is the hole, and the
reason it is a hole is a planning defect, not a build defect: the plan blocked Fleet's operating half on
a mobile odometer field that had already shipped four days before the plan was written (§2.1 below).

---

## 0. How to read this

**Evidence tiers.** Every claim carries one:

- **MEASURED** — re-derived in this session from the repository at `3793850` (HEAD of
  `claude/scorecard-quickmanage-gaps-uk76ea`, identical to `origin/main` on 2026-09-04), by `git diff`,
  `git log` or reading the file named. Reproducible by anyone with the tree.
- **DOC** — stated in the reference (`REF §n`) or the plan (`PLAN §n`) and re-read here.
- **REPORTED** — stated in the prior session of this analysis and **not re-verifiable from this
  environment** (no database credentials here). Each carries the SQL to re-run in §8.

**Scope stamp.** Diff window is the audit commit `4766944` (2026-08-28) → `3793850` (2026-09-04):
**105 commits, 18 merged PRs (#430–#447)**. MEASURED.

**What this is not.** Not a re-audit of QuickManage (no new screens were walked) and not a re-ranking
of the whole plan. It re-reads the plan's own matrix and triggers against what shipped.

---

## 1. The scorecard

### 1.1 Section totals — Critical/High rows where Haulspan was ABSENT or PARTIAL on 2026-08-28

> **Superseded the same day.** The tables in §1 record the 2026-09-07 *morning* read that led to the owner calls
> in §5. The owner made all three calls and Wave D shipped by evening; **§9 is the current row-by-row status.**

| Section | Gap rows | Closed | Still open |
|---|:-:|:-:|---|
| Safety (REF §4.2) | 9 | **6** — DQ catalog, consents, versions, company registrations, roadside, accident | D&A program · COI fields · IFTA |
| Fleet (REF §4.3) | 7 | **2** — unit documents, unit expiry alerts (in-app only) | workspace · maintenance schedules · work orders · PTI→work order · CPM/RPM |
| Accounting (REF §4.1) | 5 | **2** — invoice document gate, factoring (reduced) | per-unit profit · escrow · fuel-card import |

Medium rows: Safety closed 1 (persisted per-category lead days), Accounting closed 1 matrix row
(accessorials) plus one plan promotion that was never a matrix row (credit-limit enforcement, ACC-10),
Fleet closed 0. DOC + MEASURED.

### 1.2 Safety — row by row

| Row (REF §4.2) | Severity | 08-28 | 09-07 | Evidence |
|---|---|---|---|---|
| DQ file document catalog | Critical | PARTIAL, 4 types | **CLOSED** — driver catalog on the compliance spine, `Document` / `Agreement` / `Filing` classes | `src/lib/compliance/catalog.ts`; #430 |
| Driver agreements / consents | Critical | ABSENT | **CLOSED** — MVR, Clearinghouse and PSP records refuse without a signed consent, server-enforced | `catalog.ts` `requiresConsent`; `dq-consent-gate.db.test.ts`; #430 |
| Versioned document history | High | ABSENT | **CLOSED** — `ComplianceDocVersion` | `prisma/schema.prisma:2947`; #430 |
| Company-level registrations | High | ABSENT | **CLOSED** — `Org` subject: UCR, HVUT 2290, MCS-150, IRP, IFTA licence, certificate of insurance | `catalog.ts:176-181`; #433 |
| DOT roadside inspection register | Critical | ABSENT | **CLOSED** — `RoadsideInspection` + violations, `/safety/roadside`, in the nav | `schema.prisma:5492`; `src/lib/nav.ts:64`; #438 |
| Drug & alcohol program | Critical | ABSENT | **OPEN** — SAF-7 default DECLINE pending OQ-9; only a `DrugTest` filing category exists | PLAN §4 SAF-7, §9 OQ-9 |
| Accident / collision register | Critical | ABSENT | **CLOSED** — `Accident`, `/safety/accidents`, in the nav, linked from claims and the load drawer | `schema.prisma:882`; `nav.ts:65`; #440 |
| Insurance / COI | High | PARTIAL | **OPEN** — a certificate can be filed as a document; the structured fields (policy number, limits, certificate holder) were cut pending OQ-7 | PLAN §2 FND-1 (`:288`), §9 OQ-7 |
| IFTA | High | ABSENT | **OPEN by decision** — SAF-8 IGNORE; licence and decal are catalog categories only | PLAN §4 SAF-8 |

Medium rows: expiration-alert lead time is now a persisted per-category value (**closed**); the
out-of-app channel is still gated on `RESEND_FROM` (**open**, OQ-1) — the `ComplianceAlertSent` writer
ships with **no caller** (`src/lib/compliance/alert-marker.ts:7-11`, MEASURED). Claim-cost recovery
(SAF-4b) waits on OQ-10. CSA BASIC, HOS/ELD: IGNORE by plan.

### 1.3 Fleet — row by row

| Row (REF §4.3) | Severity | 08-28 | 09-07 | Evidence |
|---|---|---|---|---|
| Per-unit documents + expirations | Critical | ABSENT | **CLOSED** — `Truck` and `Trailer` subjects: registration, annual inspection, insurance, IRP cab card, IFTA decal, unit 2290 | `catalog.ts:205-217`; #433 |
| Per-unit compliance alerting | Critical | ABSENT | **CLOSED, one surface** — the `/compliance` expiring table. QuickManage shows the same fact in three places (in-record widget, grid cell, alerts tab); Haulspan has one, and no unit record to put a widget on | `src/components/compliance/expiring-documents-table.tsx`; REF §8 BORROW 2 |
| Equipment workspace (list / detail / edit / retire) | Medium-High | PARTIAL by decision | **OPEN** — `GET`+`POST /api/fleet` only; no `PATCH`, no `DELETE`, no `/fleet` page, nothing writes `archivedAt`; "re-measure at ≥ 8 active units" | `src/app/api/fleet/route.ts:7-16` (MEASURED) |
| Maintenance schedules (days or miles) | High | ABSENT | **OPEN** — FLT-4 "BLOCKED on the mobile odometer" — **the blocker is false, see §2.1** | PLAN §8 FLT-4 |
| Work orders + repair cost per unit | High | ABSENT | **OPEN** — FLT-2 blocked on "≥ 1 open `PtiDefect` in production" | PLAN §8 FLT-2 |
| PTI defect → work order handoff | High | PARTIAL | **OPEN** — same gate; the defect-resolution writer already exists (`markPtiDefectRepaired`, C-40) | `src/lib/pti-defects.ts:76` |
| Cost per mile / revenue per unit | High | PARTIAL | **OPEN** — FLT-5 deferred until the 1:1 driver↔truck mapping breaks **and** a cost stream exists | PLAN §8 FLT-5 |

Medium rows (fuel & MPG, live map, telematics, asset financing): 0 closed; map, telematics and
financing are IGNORE by plan.

### 1.4 Accounting — row by row

| Row (REF §4.1) | Severity | 08-28 | 09-07 | Evidence |
|---|---|---|---|---|
| Invoice-readiness gate on documents | High | ABSENT | **CLOSED** — `Customer.requiredInvoiceDocs`, shipped ON with `signed-bol` | `schema.prisma:197`; #442 |
| Factoring | High | PARTIAL | **CLOSED, reduced** — `Factor`, per-invoice assignment, NOA on the PDF; **no advance / fee / reserve ledger** (OQ-4 unanswered) | `schema.prisma:1777`; #445 |
| Per-unit profitability | High | PARTIAL | **OPEN** — FLT-5 | PLAN §8 |
| Depository fund / driver escrow | High | ABSENT | **OPEN** — ACC-8 DELETED (would add an earning kind to `SettlementLine`, the $4,816-swing habitat) | PLAN §8 ACC-8 |
| Fuel-card + toll import with chargeback | High | PARTIAL | **OPEN** — ACC-9 DELETED (C-16: no real provider CSV in hand) | PLAN §8 ACC-9 |

Medium rows: accessorials **closed** (`LoadAccessorial`, #443); AR bulk bar, AR export, per-stop
money **open**; asset ledger IGNORE. Supporting rows (REF §4.4): onboarding wizard and the notification
rules engine (rule × lead days × channel) never entered the plan; integrations marketplace IGNORE.

---

## 2. Corrections to the prior read of this gap

The earlier session's summary carried four claims that this session could not reproduce. They are
corrected here first because two of them change the owner asks in §5.

### 2.1 The DVIR odometer field already exists, end to end — the plan blocked Fleet on a phantom

The plan says, twice, that Fleet's maintenance slice waits on mobile: *"one odometer field on the DVIR
submit screen is the highest-leverage deferred item on record"* (PLAN §0.6 decision 1, repeated in §8
FLT-4: *"BLOCKED on the mobile odometer … With 0 DVIRs there is no odometer stream"*). The prior session
repeated it and asked the owner to lift the mobile deferral for that one field.

**MEASURED, it was already shipped before the plan was written:**

| Layer | Where | Since |
|---|---|---|
| Column | `PtiInspection.odometer Int?` | present at the audit commit `4766944` (`git show 4766944:prisma/schema.prisma`) |
| API | `POST /api/mobile/v1/pti` accepts `odometer?` and persists it (`route.ts:7`, `:226`; `pti-validation.ts:95`, `:141`) | same |
| Native app input | `apps/mobile/src/screens/pti-review-screen.tsx:153-159` — `Odometer (optional)`, number pad, parsed by `parseOdometerInput` | #426, 2026-08-24 |
| Native app transport | `apps/mobile/src/pti/pti-transport.ts:61` appends `odometer` to the multipart submit | same |

The field is optional on the review screen, which is the only design choice left to make (required for
PostTrip, or nudged). Everything else exists. **FLT-4's real blocker is adoption**: `PtiInspection` = 0
rows in production (PLAN §0.5, REPORTED unchanged since). That is an operations fact — no driver has
submitted a DVIR from the app — not a code gap, and no owner deferral ruling is needed to fix it.

*Why the process did not catch this.* The plan asserted an absence on a surface it had ruled itself out
of reading (`apps/mobile/**` deferred), and nobody grepped. REF §2's own method note names the class:
*"derived numbers copied from a sibling note rather than re-read from the artifact."* The reference
grep-verified every "ABSENT" claim in `src/` and the schema; the same discipline was not applied to
`apps/mobile/`. **Standing rule proposed:** a plan may not state "blocked on X being absent" without a
grep citation for X across every workspace, mobile included. Candidate DEFECT_LOG class, adjacent to
C-43 (*a model field computed for a UI that was never built reads as coverage*) — the inverse: **a UI
field that was built reads as absent because the plan's own scope rule forbade looking.**

### 2.2 The mobile deferral is not being enforced, so it is not the constraint

REPORTED: *"Mobile diff since audit: 0 lines."* MEASURED: **8 mobile commits, 45 files, +1,508 / −406
lines** between the audit and HEAD (Android build target, EAS scripts, a header/haptics UI pass, load
archive search, build number bump to 2608.19.6) — none touching PTI/DVIR. `AGENTS.md:35-37` defers
mobile *as part of the brand rollout*; feature work has continued regardless. The deferral therefore
cannot be what kept the (already-present) odometer field from mattering, and it is not a blocker Wave D
needs lifted.

### 2.3 The "329-file / 28,854-line repair patch" figure is retracted

No commit or range in the window matches it. MEASURED: from the last Wave C merge (#445, `7409ed3`)
to HEAD is **16 commits, 109 files, +2,759 / −784** (the mobile pass above plus nav-badge perf,
typography, icon and empty-state polish, one auth fix #447, one cron fix #446). The largest single
change in the whole window is ACC-1 at 153 files. Whatever the earlier figure described, it was not
committed history.

### 2.4 "Five-lens panels on register slices" — it is the routing rule, not a misapplication

PLAN §10 routes any slice touching **money / auth / tenancy / concurrency / migration** to the full
**four-lens** Fable panel. Every register slice in Waves A and B adds a table, so every one carries a
migration, so every one got a panel — SAF-3, FLT-1, SAF-5, SAF-6 all show **Panel** in §10's table; only
FLT-6 (a comment) and ACC-7's UI half ran on local gates. There is no "fable-gatekeep-contract" file in
the repository (grep, MEASURED). The consequence in §3.4 stands; the cause is §10's migration trigger,
and the fix is a routing change (§6.4), not a reprimand.

---

## 3. Where the gap-closing failed

### 3.1 Census-as-veto was overridden for Safety and never re-applied to Fleet

PLAN §0.6 decision 2 was **RESOLVED 2026-08-28**: *"Safety and Fleet are priorities (product bet
funded)."* §6 re-sequenced Wave A/B on that ruling. But §8 still holds FLT-2 on *"≥ 1 open `PtiDefect`
in production"*, FLT-4 on the (phantom) odometer, and FLT-5 on *"the 1:1 mapping breaking"* — three
0-row triggers of exactly the kind the owner overrode for Safety's 0-row `DriverDocument` table. Safety
got the bet; Fleet kept the census. DOC.

The resulting dependency loop, as the plan wrote it: work orders wait on DVIR defects → DVIR defects
wait on drivers submitting DVIRs → the plan believed that waited on a mobile field → mobile was
deferred. §2.1 removes the third link; §6 removes the first by letting a work order be opened by hand.

### 3.2 Unanswered owner questions became silent cuts

PLAN §9 lists **12** questions (OQ-1 … OQ-12). One is resolved (OQ-3). Of the eleven open, **eight gate
a feature that was cut or gated on the plan's stated default**:

| OQ | Question | What its silence removed |
|---|---|---|
| OQ-1 | `RESEND_FROM` sending domain | FND-2 email half; ACC-7 delivery ledger. Standing open "since the settlement-stack work" — still open: the alert writer has no caller |
| OQ-2 | Mobile deferral scope | FLT-4 — **void per §2.1** |
| OQ-4 | Is factoring in use; recourse; portal as reserve authority | ACC-5's advance / fee / reserve ledger |
| OQ-5 | Any driver paid per unit | ACC-3 |
| OQ-6 | Three real rate confirmations | ACC-4 per-VIN revenue |
| OQ-7 | Has a customer ever requested a COI naming them | the five structured COI fields (cut, C-43) |
| OQ-9 | D&A: consortium/TPA or in-house | SAF-7 (declined) |
| OQ-10 | Counsel on driver chargebacks | SAF-4b |

The process default was *unknown = decline*. Nothing in the plan re-asks; the questions were listed
once, at the bottom, under "owner only". §5 replaces this with *unknown = ask again, with a dated
default that ships if silent*.

### 3.3 The audit's own top borrows never got a wave

REF §8 ranks fourteen BORROWs by value ÷ cost. Shipped: #1 (one document engine), #5 (factor in the
remit-to control), #10's payment modal half. Never scheduled: **#2** (the same alert in three places),
**#3** (maintenance schedule + work-order builder + per-unit cost), **#4** (notification rules, delivery
ON by default), **#7** (KPI strips on every list), **#11** (the service-types catalog — *"seed data, not
an engine"*, and the plan's own §7 row 13 admits FLT-4 needs it), **#12** (the AR bulk bar), **#13** (a
pre-seeded tenant). REF §7 O-7 named a four-item *buildable subset*; two shipped (unit dates + alerts,
roadside register); two did not (maintenance + work orders, alert delivery ON). PLAN §7 IGNORE explicitly
refused the fleet workspace *"until the data exists"*, the map, the integration catalog, the vendor
table and the maintenance-invoice PDF. DOC.

### 3.4 Budget went to depth, not breadth

MEASURED, audit → HEAD:

| Area | Files | Added | Deleted |
|---|:-:|:-:|:-:|
| Tests (`*.test.*` under `src/`) | 311 | 33,582 | 1,322 |
| `src/lib` excluding tests | 206 | 17,383 | 988 |
| `src/components` excluding tests | 57 | 6,662 | 905 |
| `prisma/` | 14 | 4,271 | 186 |
| New `page.tsx` routes | 4 | — | — |
| New components | 30 | — | — |

Wave A was **8 PRs (#430–#437) for two frozen trees**, including two releases for one column drop
(#435 expand, #436 contract, the C-65 contract). PLAN §6 states the sizing rule as a design goal: *"every
remaining slice is small enough that its panel can see the whole diff. This is a deliberate property of
the plan."* With §10 routing every migration to a panel (§2.4), every register paid the money-code tax,
so fewer registers fit in the window, and everything L-shaped — fleet workspace, maintenance, work
orders, integrations — fell to gated or ignored.

### 3.5 Registers, not surfaces

REF §3 catalogued **376 screens**. The surfaces a prospect is shown are the truck detail with five tabs
(KPI / Financials / General / Unit Documents / Maintenance History, REF 216–247), the alerts sub-tab, KPI
strips on every list (REF 008, 152, 297), the 9-action AR bulk bar (335–337), the notification rules
engine (150–151) and the onboarding wizard (058–080). Haulspan added **4 pages and 30 components**
(MEASURED): `/claims`, `/claims/[id]`, `/safety/roadside`, `/safety/accidents`, all in the nav under
*Fleet & control* (`src/lib/nav.ts:60-66`). There is no `/fleet` route, no unit detail, no KPI strip on
any new list, and unit documents are reachable only through the compliance table. The registers are
real and enforced; there is nothing to demo *around* them.

### 3.6 Zero organic adoption

REPORTED (prior session, read-only, not re-measurable here — SQL in §8): `ComplianceDoc` 0, `Claim` 0,
`RoadsideInspection` 0, `Accident` 0, `LoadAccessorial` 0, `Factor` 0, `RemittanceBatch` 0;
`InvoicePayment` 289 = the ACC-1 backfill exactly (PLAN §0.5 predicted 289). If that still holds, every
Wave A–C table ships empty, and QuickManage ships pre-seeded (REF §8 BORROW 13). Until someone drives the
product, "not close" and "not used" are indistinguishable — which is why §6's definition of done
includes an adoption row.

---

## 4. Root cause, in one line

The plan optimised for *"small enough that the panel sees the whole diff"* and routed every migration
to a panel, so breadth was priced like money code; then it stated Fleet's blockers without grepping the
one workspace it had told itself not to touch, and nobody re-asked the owner the eight questions whose
silence had already decided eight features.

---

## 5. Owner calls — revised

Three calls were asked for in the prior session. After §2, they are:

| # | Call | Was | Now | Default if silent by **2026-09-14** |
|---|---|---|---|---|
| 1 | ~~Lift the mobile deferral for one odometer field~~ | needed | **VOID** — the field exists (§2.1). Replace with an **operations action**: one driver submits one real PreTrip from the native app this week, so the DVIR odometer stream and the `PtiDefect` trigger both start. Owner names the driver and confirms the app is on their phone | Wave D proceeds on manual odometer at work-order time (§6, FLT-2′) and picks up DVIR readings when they arrive |
| 2 | Answer OQ-1, OQ-7, OQ-9, OQ-10 | asked once | asked again here, each with a default that **ships** rather than cuts | OQ-1: in-app only, ledger half stays gated · OQ-7: cut stands · OQ-9: decline stands · OQ-10: recovery stays `off` |
| 3 | Fund Fleet as a bet, as Safety was | asked | **Override PLAN §8's census triggers for FLT-2 / FLT-4 / FLT-5** by the same ruling that funded Safety (§0.6 decision 2), and retire `fleet/route.ts`'s "re-measure at ≥ 8 units" rule for the workspace | Wave D is not started; Fleet stays at 2 of 7 |

**Process rule that goes with call 2:** every OQ carries a re-ask date and a *shipping* default. A
wave brief may not cut a feature on an unanswered question without printing the question, the date it
was last asked, and the default it is applying. The plan's §9 table gets those two columns when the owner
rules on this document.

---

**Calls made 2026-09-07.** The owner ruled on all three in one line — *"resolve all gaps and reach the
QuickManage level"* — read as: Fleet funded as a bet (call 3), §8's census triggers overridden, and every
unanswered OQ taking its **shipping** default rather than its cutting one (call 2). Call 1 is still an operations
action (one real PreTrip from the app); Wave D shipped on the manual odometer at work-order time exactly as the
default column says.

## 6. Wave D — draft scope from the open rows

> **Shipped 2026-09-07 — see §9.** The draft below is kept as the scope the owner approved; §9 records what
> landed against it, commit by commit, and what remains an operations item.

Drafted, not approved. Sized on the plan's scale (S ≈ ≤ 2 days, M ≈ ≤ 1 week, one engineer). Every
slice ends in a **page a prospect can be walked through**, not only a table behind an API — the
inversion of §3.5.

### 6.1 Core — closes five of the seven open Fleet rows

| Slice | Size | Gate (§6.4) | Depends on | Closes |
|---|:-:|---|---|---|
| **FLT-9 · Fleet workspace v1** — `/fleet` list (trucks + trailers) with a KPI strip of single-authority counts (active · out of service · documents expiring · open defects); unit detail with **General · Documents · Inspections · Maintenance** tabs, reusing `document-slots-table` for the unit subject and `pti-queries` for the inspections tab; `PATCH /api/fleet/[id]` for edit and **retire (`archivedAt`)** — the first writer of that column. Zero new tables. Retires `route.ts:7-16`'s "not a workspace" comment | M | narrow panel — auth + tenancy lens on the PATCH; no money, no migration | owner call 3 | workspace row; alerts-in-three-places (BORROW 2) lands on the detail page and the KPI strip |
| **FLT-2′ · Work orders, manual-first** — `WorkOrder` + `WorkOrderLine` + a seeded **`ServiceType` catalog** (BORROW 11, ~80 services in ~20 groups, seed data); odometer + engine hours at open **and** complete (BORROW 3); cents via `money.ts`, no stored running total (F-5); numbers never reused after void; **`PtiDefect.workOrderId` nullable**, resolved through the existing `markPtiDefectRepaired` (C-40 — no second writer); per-unit cost history on the detail Maintenance tab; printable per-repair sheet through the existing print-doc pattern. The DVIR handoff is a link, not a precondition — that is what breaks §3.1's loop | M | full panel (money + migration) | FLT-9 (a page to live on) | work orders; PTI→work order; the cost stream FLT-5 needs |
| **FLT-4′ · Preventive maintenance** — `MaintenanceSchedule` (unit, service type, `intervalDays?` / `intervalMiles?`, last service date / odometer, **next-due derived, never stored**); odometer sources in precedence order: work-order reading → `PtiInspection.odometer` (already captured, §2.1) → `Truck.odometer` typed on the unit; "next service" rows in the same three places as documents (detail widget, `/fleet` strip, `/compliance` expiring table) | S–M | narrow panel — migration lens | FLT-2′ (service types, readings) | maintenance schedules |
| **KPI strips** on `/compliance`, `/claims`, `/safety/*`, `/billing` (BORROW 7) — placement only; each number must have one authority (`listExpiringDocuments`, `arAging`, the register counts) | S | local gates | — | the "nothing to demo" half of §3.5 |

FLT-5 (CPM/RPM) stays deferred **but its trigger becomes reachable**: FLT-2′ produces the cost stream
§8 asks for. Re-open at one quarter of work orders, with the *Unattributed* bucket as a required output
(PLAN §7 BEAT "refuse the KPI tab until attribution is honest").

### 6.2 On the owner's answers — each is S and pre-designed in the plan

| Answer | Unlocks | Size |
|---|---|:-:|
| OQ-1 `RESEND_FROM` | FND-2 email half (the `alert-marker` caller, delivery **ON** for compliance — BEAT "alert delivery default"); ACC-7 delivery ledger | S + S |
| OQ-7 yes | the five structured COI fields on `Org/InsuranceCertificate` | S |
| OQ-10 counsel | SAF-4b claim recovery to settlement (M, full panel, adversarial lens on Opus per §10) | M |
| OQ-9 in-house | SAF-7 — otherwise the decline stands and is printed as a decision | — |

### 6.3 Optional — ships empty otherwise

- **Pre-seeded tenant** (BORROW 13): a seed file of auction / dealer addresses for the car-haul
  equivalent of their six brokers. S. Local gates.
- **AR bulk bar** (BORROW 12, REF §4.1 Medium): optional UI over the ACC-1 ledger, explicitly no
  schema. S–M. Local gates plus a C-2 check that every bulk action calls the existing server transition.
- **Onboarding wizard** (REF §4.4): a guided flow over `DriverCompensationPolicy` +
  `RecurringDeduction` + the DQ catalog. M. Not in this wave unless the owner names a prospect.

### 6.4 Gate routing change this wave depends on

Keep §10's rule for money, auth and data migrations. **Add:** an *additive* migration — new table, its
RLS policy, no backfill, no column drop, no data rewrite — on a slice with no money path routes to the
**narrow panel** (tenancy + migration lens), as ACC-2 and ACC-10 already did. FLT-9 has no migration;
FLT-4′ is additive; only FLT-2′ carries money and takes the full panel. Two panels for four slices, not
four. `rls-coverage.test.ts` remains the hard gate for every new table.

### 6.5 Definition of done — adds one row to the plan's

Everything in PLAN §10 (tsc · lint · vitest · `npm run build` · `check:loc` · live-DB measurement ·
deploy · self-smoke the real journey), **plus**:

- **Adoption row.** Before Wave D is called done, the census in §8 is re-run and shows, for each new
  table, at least one row **not written by a backfill or a seed** — a work order somebody opened, a
  schedule somebody set, a DVIR somebody submitted. A wave that ships empty is a wave that has not been
  tested by the only test that matters.
- **Blocker citations.** Every "blocked on" or "absent" in the Wave D brief carries a grep citation
  across `src/`, `prisma/` **and** `apps/mobile/` (§2.1's rule).

### 6.6 Sequencing

```
tree 1 (frozen, narrow panel):   FLT-9 workspace  →  KPI strips
tree 2 (frozen, full panel):     FLT-2′ work orders + ServiceType seed  →  FLT-4′ schedules
on answer:                        FND-2 email · ACC-7 ledger · COI fields · SAF-4b
operations, day 1:                one driver, one PreTrip from the app (owner call 1)
```

Tree 1 needs no owner answer and no migration; it can start the day call 3 is made. Tree 2 lands
behind it so work orders have a Maintenance tab to appear on.

---

## 7. What this document does not decide, and its falsifiers

- It does not re-rank Accounting. ACC-8 (escrow) and ACC-9 (fuel import) stay deleted for the reasons
  §8 of the plan gives; both re-open only on the owner's stated facts (a withheld deposit; a real
  provider CSV).
- It does not decide whether the native app is in any driver's hands. If it is not, owner call 1 is a
  release question first, and FLT-2′'s manual odometer is the only stream for the wave.
- **Falsifier for §1.1's "closed" column:** the §8 census showing organic rows in the closed
  registers would not change the column; showing that the `/compliance` unit rows are unreachable for
  the `owner` role would (note `src/lib/nav-access.ts:40` — `/compliance` is omitted from the role map,
  pre-existing, flagged in code, not fixed here).
- **Falsifier for §2.1:** a driver submitting a PreTrip from the current build and the row arriving
  with `odometer IS NULL` despite typing one. That would move the defect into C-27 (the parse layer
  discards the field) and reinstate a mobile fix — one line, not a deferral ruling.

---

## 8. Re-measure — read-only, run against Neon prod as the same role §0.5 used

```sql
-- adoption census (whole-table counts; neondb_owner bypasses RLS)
select 'ComplianceDoc' t, count(*) from "ComplianceDoc"            union all
select 'ComplianceDocVersion', count(*) from "ComplianceDocVersion" union all
select 'Claim', count(*) from "Claim"                              union all
select 'RoadsideInspection', count(*) from "RoadsideInspection"    union all
select 'Accident', count(*) from "Accident"                        union all
select 'LoadAccessorial', count(*) from "LoadAccessorial"          union all
select 'Factor', count(*) from "Factor"                            union all
select 'RemittanceBatch', count(*) from "RemittanceBatch"          union all
select 'InvoicePayment', count(*) from "InvoicePayment"            union all
select 'PtiInspection', count(*) from "PtiInspection"              union all
select 'PtiInspection.odometer', count(*) from "PtiInspection" where "odometer" is not null union all
select 'PtiDefect open', count(*) from "PtiDefect" where "status" = 'Open' union all
select 'Truck active', count(*) from "Truck" where "archivedAt" is null   union all
select 'Trailer active', count(*) from "Trailer" where "archivedAt" is null;

-- backfill-vs-organic for ACC-1 (289 = backfill exactly, per PLAN §0.5)
select "actorKind", count(*) from "InvoicePayment" group by 1;
```

Record the result in this file's §3.6 with the date, then apply §6.5's adoption row to it.

---

## 9. Wave D as shipped — 2026-09-07 (end of day)

Every row is a **page a prospect can be walked through**; the evidence column names the commit on
`claude/scorecard-quickmanage-gaps-uk76ea`. Local gates ran per slice (tsc · lint · LOC ratchet · vitest incl.
the live-DB suites on PostgreSQL 16 — a **C-66 deviation**, CI is PG18 · `npm run build`); the money/auth slice
(escrow + chargeback) took the adversarial review and its seven findings are fixed in `398a316`.

### 9.1 Section totals

| Section | Gap rows | Closed by evening | Still open |
|---|---|---|---|
| Safety (REF §4.2) | 9 | **9** | — (IFTA closed as a labelled worksheet, not a filing) |
| Fleet (REF §4.3) | 7 | **7** | — |
| Accounting (REF §4.1) | 5 | **5** | — (escrow refund window stays an owner/counsel rule; release is manual) |

### 9.2 Row by row

| Row | Morning | Evening | Where a prospect sees it | Commit |
|---|---|---|---|---|
| Drug & alcohol program | OPEN | **CLOSED** — pool memberships + tests, admin-only, every read audited, standing labelled a display | `/safety/drug-alcohol` | `63dd6f3` |
| Insurance / COI | OPEN | **CLOSED** — policy register (carrier, number, coverage, limits in cents, term, certificate holders), expiry with the compliance lead days, in the Expiring tab | `/safety/insurance`; `/compliance` Expiring | `00928b6` |
| IFTA | OPEN by decision | **CLOSED as a worksheet** — entered miles per truck/quarter × ledger gallons → fleet MPG, taxable, net; no tax rates; says so | `/fleet?tab=ifta` | `6774431` |
| Equipment workspace | OPEN | **CLOSED** — list, unit pages, edit, retire/restore | `/fleet`, `/fleet/truck/[id]` | `c30776a` |
| Maintenance schedules | OPEN | **CLOSED** — days-or-miles, next-due derived, alerts in three places | unit Maintenance tab; `/fleet` strip; `/compliance` | `fab65e2` |
| Work orders + repair cost | OPEN | **CLOSED** — ServiceType catalog, priced lines, cost per unit, print sheet | `/fleet?tab=work-orders` | `89f98a3` |
| PTI defect → work order | OPEN | **CLOSED** — nullable link, resolved through the existing writer | work-order lines | `89f98a3` |
| Cost per mile / revenue per unit | OPEN | **CLOSED** — RPM/CPM/MPG/margin per unit, ONE attribution gate, Unattributed bucket pinned | `/fleet/performance`; unit Performance tab | `7b6c4d6` |
| Per-unit profitability | OPEN | **CLOSED** — same fold | same | `7b6c4d6` |
| Depository fund / driver escrow | OPEN | **CLOSED** — account + ledger, contribution/release settlement kinds sign-tested at every layer, finalize re-derives under the lock | driver profile Escrow card; settlement preview | `7a15ead` `398a316` |
| Fuel-card + toll import with chargeback | OPEN | **CLOSED** — fuel ledger with an operator-MAPPED import (no vendor format imagined, C-16), per-driver chargeback default, flagged purchases become deductions | `/fleet?tab=fuel`; settlement preview | `4601c7c` `7a15ead` |
| Expiring-document notification (email half) | gated on OQ-1 | **CLOSED to the extent possible** — rules × lead days × channel, defaults ON, in-app bell; the digest emails itself once `RESEND_FROM` exists | Settings → Notifications; the bell | `2ad976c` |
| AR worklist (BORROW 12) | optional | **CLOSED** — bulk resend / call log / generate, AR export with aging buckets | `/billing` | `9753e9e` |
| KPI strips (BORROW 7) | draft | **CLOSED** — one authority per number, server-summed | claims, roadside, accidents, compliance, billing | `bdad960` |
| Onboarding wizard (REF §4.4) | optional | **CLOSED** — over the existing driver/pay/deduction/DQ routes, no new server transition | Drivers → Onboard | `2a5e736` |

### 9.3 Operations items the code cannot do for itself

> **Status 2026-09-07 (late evening), as reported by the owner:** `RESEND_FROM` is set on the verified
> `haulspan.app` domain (item 2 — done) and the `/api/cron/notifications` job is registered at cron-job.org
> (item 1 — done). PR #448 merged to `main` as `086fd6b`; this docs commit redeploys production so the new
> sender is live. GitHub Actions billing stays as it is by owner decision — the gate for this wave was the
> local ritual (tsc · lint · LOC · full vitest on PostgreSQL 16 · `next build`), recorded in #448. Items 4–5
> below remain open.
>
> **Later the same evening:** the owner cut the public origin over to `haulspan.app` (env + OAuth callbacks);
> the code fallback followed (`src/lib/app-url.ts`) and both brand-rollout gates are closed. Consequence to
> know: every MCP grant issued against the old host stops validating (`authorize-hook.ts` binds the token
> request to `appBaseUrl()/api/mcp`), so each MCP client — the claude.ai Haulspan connector first — must be
> pointed at `https://haulspan.app/api/mcp` and re-authorized once. The registrar run also settled the
> `recon-agent` / `verify-agent` question: both jobs pre-date Wave D and stay owner-registered; their
> cadence is deliberately not declared in source (a declared-but-wrong cadence would page Sentry daily).

1. **Register the cron.** `npm run ops:cron:register` (scripts/cron/register-cron-jobs.mjs) with
   `CRON_JOB_ORG_API_KEY`, `CRON_JOB_KEY` and `APP_URL` in the environment creates every missing cron-job.org
   job from the schedules declared in `src/lib/cron-monitor.ts` — including `GET /api/cron/notifications`
   (`30 8 * * *` UTC) — and leaves existing jobs untouched (`--dry-run` to preview, `--update` to align).
   Until it runs, the bell still fills on page load but nobody is emailed even with `RESEND_FROM` set.
2. **Set `RESEND_FROM`** (OQ-1) — the digest sends the next morning; nothing else to build.
3. **Deploy runs `prisma migrate deploy`** for the eight additive `20260907…` migrations (work orders,
   maintenance schedules, fuel ledger, drug/alcohol register, insurance policies, notification rules,
   escrow + fuel chargeback, IFTA mileage); no backfill, no column drop, never `db push`.
4. **Owner call 1 stands:** one real PreTrip from the native app starts the DVIR odometer stream.
5. **State the D&A authority** (OQ-9) so the register can drop its "mirror" label, and **name the escrow refund
   window** (OQ, counsel) before the first termination release.

### 9.4 Adoption row (§6.5) — not yet run

The census in §8 has not been re-run against production since the wave shipped; every new table is expected
to read 0. The wave is *built*, not *adopted*. Run §8, record it in §3.6, and only then call Wave D done.
