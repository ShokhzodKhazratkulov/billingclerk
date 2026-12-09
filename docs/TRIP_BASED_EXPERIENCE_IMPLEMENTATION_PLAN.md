# Haulspan Trip-Based Experience Implementation Plan

> **STATUS: v1.2 — owner-directed competitive expansion in validation (2026-08-23).**
> Structure and prose revised; **no technical decision, blocker, invariant, schema block
> or gate was weakened or changed in substance.** A four-way fact-check re-opened every
> cited source file: 178 citations verified, 18 corrected, 9 unsourced claims either
> given their citation or deleted. Supersedes v1 (which superseded DRAFT v0; the v0→v1
> change record is Appendix A). Repository basis: `ums222/BillingClerk`.
> Evidence base: `docs/TRIP_OPS_PRODUCTION_CENSUS.md` (live production measurement,
> Neon `winter-thunder-86883063` branch `br-cold-breeze-aixekvvt`, 2026-08-11) plus a
> measured repository baseline with `file:line` citations carried inline. Where this
> document states a fact about the codebase it carries a citation; about the business,
> a census number. Claims that could not be sourced were deleted rather than softened.
>
> **2026-08-22 owner-directed delivery note.** The owner explicitly authorized the
> Mapbox route and route-order slice that this plan had deferred. P-2 is now closed by
> the fail-closed Mapbox Directions/Matrix implementation described below, and Phase 13
> has a narrow first scope: route visualization, road-distance economics, and a
> dispatcher-confirmed stop-order preview. Its narrower deferral of candidates,
> opportunity matching, and predictive arrival risk was superseded by the 2026-08-23
> direction below.
>
> **2026-08-23 superseding owner direction.** The owner explicitly authorized the full
> competitive Trip-planning programme after reviewing Ship.Cars with sample data: a
> selectable booked-freight sandbox, ephemeral load candidates, pre-commit Mapbox route
> economics, available-Haulspan-load matching and proactive in-app watches, deterministic
> schedule/assignment assistance, measured usability telemetry, and the native driver
> Trip journey. Those items are therefore no longer future scope. G-6 remains a
> falsifiable adoption/rollout measurement, not an implementation veto. P-4 still blocks
> claiming the native write journey production-graduated or enabling it broadly until the
> recorded physical-iPhone airplane-mode/kill/reconnect gate passes; it does not block
> implementing and testing the path behind the Trip pilot controls. This note supersedes
> older “deferred” prose below where the two conflict; the safety, tenancy, money,
> concurrency, evidence, and human-approval invariants remain unchanged.

---

# 1. The decision — read this first

Haulspan adds **Trip Operations as a parallel execution mode** over the existing
load-based TMS. The unit of value is the **driver-day run**: an ordered, multi-stop,
same-day sequence of loads the driver is already hauling. The existing `/dispatch`
table, kanban and weekly boards remain the default workflow; trips live in a new
`/trips` workspace (§8). The original delivery was a **route sheet with money attached**.
The 2026-08-22 and 2026-08-23 owner directions extend that surface with a staged
what-if planner, Mapbox road routing and economics, opportunity filling, deterministic
planning assistance, and a native Trip workspace. Every recommendation remains
preview-before-apply and version checked; no optimizer may release, book, or mutate a
Trip by itself.

## 1.1 What we are building

```text
Shared commercial and financial core
Customer → Order → Load → Vehicle → Billing / AR / QBO

Direct Load Operations
Load → Driver / Truck / Trailer → Pickup → Delivery

Trip Operations  (the multi-load, single-day, multi-stop run)
Trip → Driver / Truck / Trailer → Ordered Stops
     → Multiple Loads across multiple brokers
     → Vehicle movements (1 per load in 99.1 % of cases)
```

Production is unambiguous about what the run means (census §1, §3):

```text
487 of 539 driver-days already carry 2+ loads          (90 %)
122 driver-days carry 2 loads across 2 origins and 2 destinations   → 4 stops
 57 driver-days carry 3 loads across 3 origins and 3 destinations   → 6 stops
188 multi-load driver-days span 2 brokers, 68 span 3, 14 span 4
 13 of 1,526 loads carry more than one vehicle                      (0.9 %)
```

The run is already happening; what does not exist is a first-class object for it — an
ordered stop sequence, a run-wide capacity check, and one driver earning instead of N
per-load earnings.

## 1.2 What the measurements changed

Draft v0 was written before anything was measured; the census and a six-dimension
repository baseline contradicted it in load-bearing places (full 36-row record:
Appendix A). The five changes that reshape scope:

1. **Thesis re-anchored on multi-load runs, not multi-vehicle loads** (0.9 % of loads
   carry >1 vehicle; 90 % of driver-days carry 2+ loads). The primary planning UX stays
   run-first, while execution now safely handles every active vehicle as its own movement,
   inspection authority and offline command. Only the richer document/report expansion
   remains deferred (§10, §17).
2. **Single-day runs** (95 % deliver the pickup day). No week-spanning statements, no
   mid-trip handoff, a one-day offline window (§9.3).
3. **No fleet data exists** (4 truck numbers, 0 trailers, 0 `PtiInspection` rows).
   Phase 1 ships models only — no `/fleet` CRUD UI — and the capacity gate cannot ship
   until the owner enters trailer capacities (P-1).
4. **The production native baseline was dark** (4 `LoadWorkflow` rows, 3 devices,
   0 expenses ever), but the owner subsequently authorized implementation. Native Trip
   read, execution, evidence, COD, offline replay and push deep links are now implemented
   and tested behind pilot controls. **P-4 still blocks broad production graduation; P-5
   is closed; G-6 measures rollout and does not veto implementation.** Trip expenses
   remain separately scoped out (§11.3).
5. **The settlement layer blocks Phase 11 twice.** `SettlementLine.kind` is the sign
   discriminator, so a bare `"trip"` kind would make every trip earning subtract
   (PR 0-A); and "Trip" already means one load in the statement code (PR 0-B).

## 1.3 What we build first

```text
PR 0-A — EARNING_KINDS refactor (23 call sites) + QBO mapper   [independent, now]
PR 0-B — StatementTripRow → StatementLoadRow (14 files in src/, 18 repo-wide)
                                                               [independent, now]
PR 0-C — settlement seam split, zero behavior change           [independent, now]
PR 1   — Truck + Trailer + Driver/Vehicle composite tenant keys
PR 2.1 — Trip / TripLoad / TripStop / VehicleMovement / TripCommand + RLS
PR 2.2 — pure trip contracts (tiered, C-8 clean)
PR 2.3 — trip services + the load-owner lock on PUT /api/loads and loads/create.ts
PR 3.x — read-only trip API and workspace
```

Do not start the drag-and-drop builder before those are merged, deployed, live-database
verified and smoke-tested. Do not start Phase 11 before PR 0-A, PR 0-B and PR 0-C are
merged and deployed. Native Trip work is implemented and tested behind the Trip pilot;
do not broadly enable or call its write journey production-graduated until P-4 records a
passing physical-device run. P-5 is closed and G-6 governs rollout measurement rather
than implementation. The full phase plan with per-PR gates is §14; the definition of
production-ready is §18.

## 1.4 Open items — everything undecided, in one place

Everything below requires the owner or a future measurement. **Nothing else in this
document is open**; every other statement is a ruling.

| ID | Open item | Blocks | Status |
| --- | --- | --- | --- |
| **P-1** | Owner enters `nominalVehicleCapacity` for every trailer. The value exists nowhere in production (census §4) | The capacity gate (§7 Ready, §8.4, §18 item 5) | Owner data entry, ungated by code |
| **P-2** | Road-distance service with refuse-rather-than-guess semantics | Deadhead, empty-slot miles, capacity-mile utilization, `PerMile` compensation basis (§8.4, Phase 12) | **CLOSED 2026-08-22** — current Trip stop coordinates feed server-side Mapbox Directions; missing coordinates return an explicit incomplete plan, and no route geometry is persisted |
| **P-3** | ~~`Vehicle.vehicleWeightLbs Int?` + parse-and-backfill from the free-text `vehicleWeight String?` column, with an unparsed-rows report~~ **RE-SCOPED 2026-08-11 — see below.** Add `vehicleWeightLbs Int?` with a `> 0` CHECK. **No parser, no backfill.** | Onboard weight (§8.4) | **OWNER DATA ENTRY** — same class as P-1, no longer engineering work |
| **P-4** | A recorded **passing** run of both mandatory lanes in `docs/mobile/phase-5/PHYSICAL_DEVICE_GATE.md`: legacy Direct Load integrity plus Trip APNs/offline execution/multi-VIN COD/stale-plan recovery. No passing Trip run is recorded today. | Broad production enablement and a production-graduated claim for native Trip writes; implementation may proceed behind pilot controls per the 2026-08-23 owner direction | Owner device + engineering session |
| **P-5** | ~~Paid Apple Developer enrollment — remote push requires it (docs/mobile/PHASED_EXECUTION_PLAN.md:382)~~ | Every device-observed notification gate | **CLOSED 2026-08-11** — owner confirmed the account is approved and connected |
| **O-1** | Owner confirms the `trailerType` vocabulary (`CarHauler`/`Hotshot`/`Flatbed`/`Other`) before PR 1.2 builds a form around it. It is a NEW closed set with no legacy data to validate against; widening it later is a DROP-and-re-ADD of the CHECK plus the `as const` array, through a migration | PR 1.2 | **CLOSED 2026-08-11** — owner confirmed the four members. The CHECK ships as written in migration 20260811160000 |
| **O-2** | G-6 adoption measurement: after four weeks of real dispatcher use, run the §14 G-6 queries against production. Abort rule stated there | Broad rollout and prioritization after the pilot; no longer blocks implementation | Future census re-run |
| **O-3** | G-9 measurement: multi-vehicle loads ≥ 100 (query in §14 Phase 9), or an owner commitment to car-haul equipment | Phase 9 | Future census re-run or owner decision |
| **O-4** | Phase-0 paper artifacts owed before PR 2.1: final domain glossary, status transition table, role/action matrix, capacity block/override matrix (itself blocked on P-1), settlement source matrix (§12.1) | PR 2.1 | Engineering write-up |
| **O-5** | Reimbursement/chargeback design: `DriverExpense` payer discriminator + backfill decision (§11.3). Explicitly NOT a trip deliverable | Any future reimbursement work | Its own PR programme |

### P-3 was falsified by measurement, 2026-08-11

This plan assumed `Vehicle.vehicleWeight` held free text worth parsing. Measured against
production:

```sql
SELECT count(*) AS total, count("vehicleWeight") AS non_null,
       count(*) FILTER (WHERE "vehicleWeight" ~ '[0-9]') AS containing_a_digit
FROM "Vehicle";
--  total | non_null | containing_a_digit
--   1549 |       17 |                  0
-- and all 17 non-null values have length = 0 (empty strings)
```

**The column has never held a value.** A parse-and-backfill would ship a parser, an
unparsed-rows report and a test suite for zero rows of input — dark code by the same
standard that deferred the offline outbox. P-3 therefore reduces to a nullable column
plus a CHECK, and the *data* becomes an owner obligation identical to P-1.

**Consequence for §8.4 and §7 Ready:** the capacity gate now has **two** independent
owner-data blockers, not one. Vehicle-count capacity waits on P-1; weight capacity waits
on P-3. Neither rule can evaluate, and §7's "skip when absent, do not vacuously pass and
do not unconditionally block" ruling governs both.

### Two ordering defects in this plan, found while executing it

**PR 0-C must precede PR 0-B.** §14 lists 0-B first. `statement.ts` was at 594/600, and
0-B's rename comments push it to **601** — the rename consumes exactly the six lines of
headroom that 0-C exists to create. Executed as 0-C → 0-B.

**PR 1.4 cannot precede PR 2.1.** 1.4 adds `PtiInspection.tripId`, and `Trip` does not
exist until 2.1 creates it. The composite FK is undeclarable in 1.4's position. Correct
order is **1.3 → 2.1 → 1.4**.

**PR 1.2 has no host surface as written.** It is specified as a selector "on the trip
assignment panel", which Phase 4 builds. Resolved by resequencing rather than inventing a
workspace: 1.3 lands `Load.truckId`/`trailerId` first, giving direct-load equipment
assignment a real home on the existing load form; 1.2 ships the reusable selector there;
Phase 4 reuses the same component. Still no `/fleet` CRUD workspace.

---

# 2. Measured baseline

## 2.1 Production (census, 2026-08-11)

| Domain | Measured | Trip implication |
| --- | --- | --- |
| Loads | 1,526 total; 1,522 in `org_default`; 1,514 Delivered, 9 Pending, 3 InTransit (census §2) | Historical baseline only; rollout now uses isolated `org_trip_pilot` and protects `org_default` |
| Order → Load | 1,526 orders, 1,526 loads, **all 1:1** (census §2) | No split precedent. Do not build a split step |
| Vehicles per load | 1,513 loads with 1 vehicle, **13 with 2**, none with more (census §2) | Do not center the planner on it; exact per-movement custody is still a safety requirement |
| Vehicle rows | 1,549 (1,539 live); source: 1,483 `legacy-flat`, 53 `legacy-count-placeholder`, 13 `manual` (census §2) | Most "vehicles" are import artifacts, not scanned units |
| VIN coverage | **715 of 1,549 (46 %)** full 17-char normalized VIN (census §2) | VIN confirm is a soft gate |
| Driver-days | 539 total; **487 multi-load (90 %)**; largest 8 loads (census §3) | This is the trip |
| Same-day delivery | **1,451 of 1,522 (95 %)**; 32 at +1 day; 16 at +2..8; **24 negative** (census §3) | Single-day runs. 24 negative gaps are a separate data-quality defect |
| Drivers | 19 (14 active); 4 with `truckNumber`, **0 with `trailerType`**, 0 with `unitCount`, 18 with `marginPercent > 0` (census §4) | No fleet data exists to migrate |
| `marginPercent` spread | 0 %×1, 12 %×9, 30 %×2, 63 %×1, 70 %×6 (census §4) | Genuinely mixed commercial relationships; a single trip pay basis is wrong |
| `PtiInspection` | **0 rows** (census §4) | The PTI Ready gate has nothing to evaluate |
| Native execution | 4 `LoadWorkflow`, 22 commands, 3 `MobileDevice`, 0 `MobileFinanceCommand`, 0 `CodCollection`, 0 `DriverExpense`, 4 `LoadInspection` (census §5) | Historical adoption baseline; implementation is now pilot-scoped and P-4 gates broad graduation |
| `LoadCompensation` | **1,526 of 1,526 (100 %)**; `allocatedGrossCents` confirmed (census §6) | Trip gross reads it directly and throws on missing |
| `SettlementLine` kinds | `load` 1,564 lines / $360,802.25; `advance` 51; `cod-collected` 51; `deduction` 46. **No `tripId` column** (census §6) | The draft's enumeration is right; `trip` is the only addition |
| Settlements | 103 Paid, **18 Voided**, 1 Finalized, 1 Draft (census §6) | Void→re-settle is exercised, not theoretical |
| `OrgConfig` | **1 row in all of production** (census §7) | Feature-flag plumbing is new work |

## 2.2 Repository

| Domain | Measured state | Trip implication |
| --- | --- | --- |
| Commercial data | `Order → Vehicle → Load` with order-level financials and load-level compensation; a DEFERRABLE constraint trigger enforces `Σ allocatedGrossCents = OrderFinancials.grossRate` for Confirmed orders (prisma/migrations/20260716230000_p6_canonical_writer_split/migration.sql:294-340) | Strong foundation. Do not rebuild, and do not write Load money outside the canonical writer |
| Dispatch | `dispatch-board.tsx` pinned at 741 LOC (scripts/check-loc.mjs:50); it already owns table, kanban, week mode, six `useUrlState` calls, filters, drawers and two lazy-loaded DnD surfaces (src/components/dispatch-board.tsx:13-73,39-69) | New workspace, not an extension |
| Driver execution | One `LoadWorkflow`, 10 states, created **lazily and unconditionally** at `load.driverWorkflow ?? tx.loadWorkflow.create(...)` (src/lib/mobile/workflow-server.ts:249-257) — there is no trip check there today | This is the enforcement site for invariant 8. It must be named in the PR that needs it |
| Mobile contract | `MobileLoad` is native-only, declared three times: interface (apps/mobile/src/domain/types.ts:44-87), zod schema (apps/mobile/src/lib/schemas.ts:62-115), hand-built server projection (src/app/api/mobile/v1/loads/route.ts:103-161). Only `DriverWorkflowView` is genuinely shared | `MobileTrip` is **not** symmetric with `MobileLoad`. Pick one source of truth if it is ever built |
| Money | Integer cents, all formulas in `src/lib/money.ts`; `settleManual` **throws** when driverPay > gross (src/lib/money.ts:247); `LoadCompensation` carries a CHECK forbidding negative net (prisma/migrations/20260716160000_p6_order_vehicle_phase1/migration.sql:234-241) | A guaranteed day-rate trip is unrepresentable without an explicit ruling (§5.7) |
| Settlement | `kind` is the sign discriminator (src/lib/settlement.ts:89,173,178); Settlement locked first (src/app/api/settlements/route.ts:86), Driver second (:116); loads claimed by conditional `updateMany` + shortfall throw, never row-locked (:200-207) | Trip settlement extends this mechanism verbatim |
| Equipment | `Driver.truckNumber`, `Driver.trailerType`, `unitCount`, `weeklyCarCapacity`; `PtiInspection.equipmentLabel` is free text whose own comment says "no Truck/Trailer entity exists yet" (prisma/schema.prisma:3106-3109) | The schema itself names the gap PR 1 closes |
| Tenancy | `rls-coverage.test.ts` discovers tables from the live catalog (`information_schema`, any `public` BASE TABLE with an `orgId` column) so new trip tables auto-enroll (src/lib/rls-coverage.test.ts:50-61), but it asserts only FORCE and a policy **name** (:100-121) and runs as the CI superuser | Auto-enrollment is real; proof of isolation is not. §4.12 |
| Concurrency | `withOrg` is READ COMMITTED with a 15s timeout (src/lib/with-org.ts:64-77); advisory locks must use `$executeRaw` via `takeAdvisoryXactLock` (src/lib/advisory-lock.ts:5-23), enforced by a source-scanning test (src/lib/advisory-lock.test.ts:31-54,59-82) | Every trip write follows this or repeats the C-20 outage |
| Sequences | Zero `CREATE SEQUENCE` / `SERIAL` / `autoincrement()` in the whole schema | Trip numbering must copy the AppConfig counter (src/lib/invoice.ts:181,199-207) |
| Nav | Registration is data-only in a flat `NAV: NavItem[]` (src/lib/nav.ts:27-42) consumed by the antd shell, the legacy shell and the ⌘K palette; `nav-integrity.test.ts` fails if an href has no matching route | Adding `/trips` lights up three surfaces at once |
| Client boundary | C-8; `load-money.ts`'s header states the rule verbatim (src/lib/load-money.ts:1-19); server modules mark `import "server-only"` as line 1 (src/lib/mobile/load-assignment-server.ts:1) | §13 tiering is mandatory, not stylistic |
| LOC ratchet | `MAX_LOC = 600` hard gate (scripts/check-loc.mjs:34); `validation.ts` pinned at 906 (:101); `settlement-assembly.ts` 537; settlements route.ts 460 (unpinned); `statement.ts` 594; `rls-behavior.test.ts` 449; `rls-behavior-attention.test.ts` 557 | New files, not appends — everywhere trip money and trip RLS land |

BillingClerk's P6 structure already separates commercial orders, cargo vehicles, child
loads, order financials, and load compensation. Trip Operations sits above it and never
writes through it.

---

# 3. Locked product architecture

## 3.1 Operational grains

```text
Order
The commercial agreement with one customer or broker. 1:1 with Load in
all 1,526 production rows (census §2).

Load
A dispatchable and billable transportation obligation. THE aggregation
unit for trips: 90 % of driver-days carry 2+ (census §3).

Vehicle
One physical automobile. 99.1 % of loads carry exactly one (census §2),
so the vehicle grain is a detail of the load, not a planning unit.

Trip
One planned same-day run for a primary driver, truck and trailer,
containing an ordered series of stops and two or more loads.
```

The demotion of Vehicle is deliberate — the draft treated Vehicle as a planning grain;
production says the reverse. Everything built on the per-vehicle grain is deferred to
§17 or a census-gated phase.

## 3.2 Direct versus trip execution

A load is executed in one of two ways:

```text
DIRECT
Load.driverId + Load.truckId + Load.trailerId

TRIP
Active TripLoad → Trip.driverId + Trip.truckId + Trip.trailerId
```

`TripLoad` with `removedAt IS NULL` is the canonical signal that a load belongs to Trip
mode.

**RULING: the `Load.driverId` projection is a call into the canonical driver-assignment
path, not a column write.** A raw `tx.load.update({ data: { driverId } })` skips four
things and raises on a fifth:

1. `workflowReassignmentDecision` refuses a driver change once the `LoadWorkflow` is
   past `Assigned` — repointing would make the audit trail claim the new driver
   performed the old driver's commands (src/lib/mobile/assignment-contract.ts).
2. `reconcileAssignedWorkflow` repoints or deletes the `LoadWorkflow` row
   (src/lib/mobile/load-assignment-server.ts:56-80).
3. The loads PUT re-derives the money split with the **new** driver's margin —
   `driver && driver.marginPercent > 0 ? settle(...) : settleManual(...)`
   (src/app/api/loads/route.ts:255-282); skipping it leaves the ledger on the old
   proportion.
4. `notifyNewLoadAssignment` fires a per-load push.
5. `driverId`/`driverAssigned` are in both the `UPDATE OF` list and the ROW comparison
   of `p6_guard_shared_load_mutation`, which RAISEs without `app.p6_canonical_write='on'`
   (prisma/migrations/20260716230000_p6_canonical_writer_split/migration.sql:52-104;
   marker set at src/lib/p6/legacy-sync.ts:414).

Therefore the projection contract is:

```text
projectTripDriverToLoads(trip, loads):
  runs inside withOrg, with SELECT set_config('app.p6_canonical_write','on', true)
    or routed through src/lib/p6/
  calls workflowReassignmentDecision PER LOAD
  REFUSES THE WHOLE RELEASE with a 409 listing blocking loads
    — never partially projects
  calls reconcileAssignedWorkflow
  re-derives the split through settle/settleManual, OR the plan explicitly
    declares trip loads excluded from per-load pay (see §11.5)
  fires ONE trip-release notification, not N per-load assignment pushes
```

Eventually:

```ts
effectiveDriver(load) =
  load.activeTrip?.driver ?? load.directDriver;
```

The same effective-assignment helper resolves truck and trailer.

## 3.3 Loads remain the billing grain

One run routinely spans brokers — of the 487 multi-load driver-days, **188 span 2
brokers, 68 span 3, 14 span 4** (census §3) — with different invoice recipients, terms,
quick-pay fees, due dates, payment statuses and QBO records.

```text
Broker receivable → Order / Load
Driver earning     → Direct Load or Trip
```

**RULING: there is no authoritative `Trip.invoiceStatus`** — the cross-broker run is
the normal case, so a trip-level invoice status would be wrong for most trips by
construction.

---

# 4. Non-negotiable invariants

Each invariant names where it is enforced. An invariant with no named server-side
enforcement site is C-2 (display-only guard) and does not count.

1. **One active execution owner per load.** A load cannot be directly dispatched and
   assigned to an active trip independently.
   *Enforcement:* this spans two tables (`TripLoad` membership and `Load.driverId`), and
   no index can span tables. Measured: `PUT /api/loads` and `src/lib/loads/create.ts`
   contain **zero** `FOR UPDATE` and zero `takeAdvisoryXactLock` calls (verified). Load
   row locks DO exist elsewhere — src/lib/mobile/workflow-server.ts:177-183,
   src/app/api/loads/[id]/review/route.ts:34-38 and src/lib/load-checkin-server.ts:31-35 —
   but none of them is on the dispatch-assignment path.
   Therefore **both** the direct-dispatch path and the trip-membership path must take
   `takeAdvisoryXactLock(tx, \`${orgId}:load-owner:${loadId}\`)` as their first statement
   inside `withOrg`, then re-read state inside the lock. This modifies two existing hot
   paths and is in PR 2.3's stated scope, not deferred.

2. **One active trip per load.** Enforced by the hand-written partial unique
   `TripLoad_active_load_key ON ("orgId","loadId") WHERE "removedAt" IS NULL`.

3. **Trip membership is load-level.** A load moves whole or not at all. Production has
   **zero** order splits (1,526 orders, 1,526 loads, census §2), so this is a refusal
   rule with no accompanying split workflow.

4. **One primary driver, truck and trailer per trip in v1.** A handoff does not mutate
   the trip: the ruling is **remove the affected TripLoads and re-dispatch DIRECT**
   (§17). 95 % of loads deliver same-day (census §3) so the case is rare, and
   `VehicleMovement` has no receiving-side link or "already onboard" stop type — a
   successor trip would need a fictitious pickup stop, forging evidence invariant 11
   declares immutable.

5. **Pickup precedes delivery.** Every active `VehicleMovement.deliveryStop.sequence`
   exceeds its pickup stop's, **and both stops belong to the same trip** — structural
   via the composite FK `(orgId, tripId, stopId) → TripStop(orgId, tripId, id)` (§5.5).
   *Enforcement:* the readiness validator **and** a post-mutation assertion after
   reorder, stop cancel, movement create and amendment — not only after reorder.

6. **Onboard count may never become negative,** and must be zero after the last stop.
   Same enforcement points as invariant 5.

7. **Trailer capacity is evaluated after every stop** — *only once
   `Trailer.nominalVehicleCapacity` exists*. It exists nowhere in production today
   (census §4). Until the owner enters it (prerequisite P-1), the capacity gate is
   **not shipped**; it does not default, and it does not evaluate to "unlimited".

8. **`LoadWorkflow` and Trip execution do not run simultaneously — scoped to RELEASED
   trips.** Planning membership is an itinerary overlay that does not touch
   `LoadWorkflow`. *Enforcement site, named:* `src/lib/mobile/workflow-server.ts:249-257`
   creates the workflow lazily and unconditionally today
   (`load.driverWorkflow ?? (await tx.loadWorkflow.create({ ... }))`) with no trip check.
   That create path must refuse with a typed reason (returning the trip identity) when an
   active `TripLoad` on a released trip exists, mirrored in the driver assignment-list
   builder and on `TripLoad` creation when a started `LoadWorkflow` exists.

9. **A trip earning and its child load earnings cannot both settle.** *Enforcement:* not
   a live join — the immutable `settledOnSettlementId` stamp on **both grains** (§12.2).
   A load whose gross funded a confirmed `TripCompensation` is frozen to that
   compensation by `TripCompensationLoad` (§5.7).

10. **Trip completion is not payment completion.** Invoices, AR, broker payment, driver
    settlement and QBO synchronization retain separate states.

11. **Finalized history is immutable.** Completed trip compensation, signed condition
    reports, manifests and finalized settlement lines use snapshots or void-and-reissue
    — which requires `TripCompensation` to support a `Voided` state and a second row
    (the draft's two overlapping full uniques made that impossible, §5.7).

12. **All new tenant data is RLS-governed — proven by four artifacts, not one.**
    Measured: `grep -c relrowsecurity src/lib/rls-coverage.test.ts` returns **0**; the
    gate asserts `relforcerowsecurity` only, counts policies literally NAMED
    `tenant_isolation` without reading `qual`/`with_check` (so `USING (true)` passes),
    and runs as the CI superuser which bypasses RLS
    (src/lib/rls-coverage.test.ts:100-121); nothing forces a new table into a behavior
    test — the five PTI tables shipped 2026-08-06 with zero fixtures and CI stayed
    green. The four artifacts:

    | Artifact | Proves | Gating |
    | --- | --- | --- |
    | `rls-coverage.test.ts` | DDL **existence** only: FORCE set, a policy named `tenant_isolation` exists. Auto-enrolls new tables from the live catalog (src/lib/rls-coverage.test.ts:50-61) — no edit needed | `describe.skipIf(!DATABASE_URL)` |
    | NEW `rls-ddl-<area>.test.ts` | `relrowsecurity` AND `relforcerowsecurity` true; **exactly one** policy named `tenant_isolation` with `cmd='ALL'`, `permissive='PERMISSIVE'`, `qual === with_check ===` the exact expression; `orgId` NOT NULL; every composite FK's `conkey`/`confkey`/`confdeltype` | `describe.skipIf(!DATABASE_URL)` **alone** — it opens one connection; over-gating cost real coverage before |
    | NEW `rls-behavior-<area>.test.ts` | The policies actually FILTER: owner seeds two orgs, the NOBYPASSRLS `rls_app` role SELECTs under the GUC and sees zero cross-org rows; a cross-org INSERT is rejected with `42501`; with **no** GUC set, zero rows | `describe.skipIf(!DATABASE_URL || !RLS_APP_DATABASE_URL)` |
    | `scripts/assert-rls-role.mjs` | The connecting **role** only. It never inspects a table or a policy (scripts/assert-rls-role.mjs:16-52) | Runs in the Vercel build |

    Budget **two NEW files per schema phase**. `rls-behavior.test.ts` is 449 LOC and
    `rls-behavior-attention.test.ts` 557 against `MAX_LOC = 600` (scripts/check-loc.mjs:34)
    — neither can absorb new tables. The migration adds **no GRANT** (ALTER DEFAULT
    PRIVILEGES already covers `rls_app`, and an explicit GRANT breaks
    `prisma migrate dev`'s shadow database), and no trip table goes in `BOOTSTRAP_EXEMPT`.

13. **Every closed vocabulary has four legs**: `String` + inline union comment in
    `schema.prisma`, a named DB CHECK `"<Table>_<col>_check"`, an `as const` array, and
    a `z.enum` over it (zero Prisma enums exist in the 3,223-line schema; contract at
    src/lib/validation.ts:37-42). The arrays go in **new zero-server-import modules**
    (`src/lib/fleet-vocabulary.ts`, `src/lib/trips/vocabulary.ts`) — *not* in
    `validation.ts`, pinned at 906 LOC in scripts/check-loc.mjs:101, where one appended
    line fails `npm run check:loc` in CI (.github/workflows/ci.yml:83-91).

14. **Every trip mutation is serialized by the trip advisory lock.**
    `takeAdvisoryXactLock(tx, \`${orgId}:trip:${tripId}\`)` is the FIRST statement inside
    `withOrg` for every trip mutation and driver command; the requestId lock is a
    SECOND, separate key for replay collapse only — it never serializes two different
    commands on the same trip, and the repo's own precedent takes both
    (src/lib/mobile/workflow-server.ts:176-183). **`$executeRaw` only**: `$queryRaw` on
    `pg_advisory_xact_lock` throws "Failed to deserialize column of type 'void'" and
    500'd 12 production write sites for a week (src/lib/advisory-lock.ts:5-23;
    docs/DEFECT_LOG.md:621-657); the source-scanning test
    (src/lib/advisory-lock.test.ts:31-54,59-82) gets every new trip write file added to
    its presence list in the same PR.

15. **`expectedVersion` is a one-statement CAS, never read-compare-write.**
    `updateMany({ where: { id, orgId, version: expectedVersion, status: { in: ALLOWED } },
    data: { version: { increment: 1 } } })`, branching on an affected count of exactly 1,
    409-stale otherwise (precedent: src/lib/needs-attention/decision-claim.ts:381-405).
    `isolationLevel: 'RepeatableRead'` is forbidden — `withOrg` is deliberately READ
    COMMITTED (src/lib/with-org.ts:64-77) — and office re-ranking, ETA refresh, geocode
    backfill and financial recompute must **not** bump `Trip.version`, or every offline
    client 409s on reconnect.

16. **Global settlement lock order is Settlement → Driver → Organization.** No trip path
    may take a Driver lock while holding a Trip lock. Measured: Settlement `FOR UPDATE`
    first for every PATCH (src/app/api/settlements/route.ts:86), then Driver (:116), then
    the previous statement (src/lib/settlement-ledger.ts:69-79); the create path is
    Driver → Organization with an explicit anti-deadlock comment
    (src/app/api/settlements/read-create.ts:94,103).

---

# 5. Target data model

Every block below replaces the draft's version. Six corrections are C-1
tombstone-unique shapes that would have shipped a permanently-burned key; three are
composite tenant FKs whose single-column form is cross-tenant-satisfiable because
PostgreSQL RI checks bypass RLS.

## 5.1 Fleet assets

### `Truck`

```prisma
/// A power unit the org owns, leases or dispatches. Fleet-asset foundation for
/// Trip Operations (§5.1). Until this table existed the only equipment identity
/// in the system was PtiInspection.equipmentLabel, a free-text string whose own
/// comment says "no Truck/Trailer entity exists yet" (prisma/schema.prisma:3106-3109).
///
/// NOTHING references Truck yet, deliberately: Load.truckId lands in PR 1.3,
/// PtiInspection.truckId in PR 1.4, Trip.truckId in PR 2.1. Each of those PRs adds
/// its own back-relation field here. Declaring them now fails `prisma validate`.
model Truck {
  id            String    @id @default(cuid())
  orgId         String
  unitNumber    String
  vin           String?
  year          Int?
  make          String?
  model         String?
  licensePlate  String?
  plateState    String?
  ownershipType String?   // "Owned" | "Leased" | "OwnerOperator"; mirrors Truck_ownershipType_check
  odometer      Int?      // whole MILES, not money (every money column in this schema ends in Cents)
  status        String    @default("Active") // "Active" | "OutOfService"; mirrors Truck_status_check
  /// THE retirement tombstone, and deliberately the ONLY one: `status` carries no
  /// 'Archived' member, so the partial unique indexes below key off a single
  /// unambiguous signal. Two tombstone signals on one row drift apart and the
  /// index then guards the wrong one.
  archivedAt    DateTime?
  createdAt     DateTime  @default(now())
  updatedAt     DateTime  @updatedAt

  org Organization @relation(fields: [orgId], references: [id], onDelete: Cascade)

  /// The composite identity is the target for every same-tenant child FK
  /// (Trip.truckId, Load.truckId, PtiInspection.truckId).
  @@unique([orgId, id])
  /// Prisma @@unique can't express a WHERE, so unit-number and VIN uniqueness are
  /// demoted to plain @@index here and the real uniqueness is owned by the partial
  /// unique indexes "Truck_orgId_unitNumber_active_key" / "Truck_orgId_vin_active_key"
  /// (WHERE "archivedAt" IS NULL) in migration 20260811160000_fleet_assets_foundation.
  /// C-1: a full unique here would let an archived truck burn its unit number forever.
  @@index([orgId, unitNumber])
  @@index([orgId, vin])
  @@index([orgId, status])
}
```

### `Trailer`

```prisma
/// A trailer. `trailerType` is the FORM FACTOR only; the open/enclosed axis is the
/// separate `enclosed` boolean, so the two are orthogonal and cannot contradict each
/// other. The CarHauler/Hotshot split mirrors the equipment split pti-templates.ts
/// already makes (CarHaulTruck vs HotshotTruck).
///
/// Same deliberate absence of back-relations as Truck — see that model's note.
model Trailer {
  id                     String    @id @default(cuid())
  orgId                  String
  unitNumber             String
  vin                    String?
  year                   Int?
  make                   String?
  model                  String?
  licensePlate           String?
  plateState             String?
  trailerType            String    // "CarHauler" | "Hotshot" | "Flatbed" | "Other"; mirrors Trailer_trailerType_check
  /// Whole VEHICLES, not money. >= 1 enforced by Trailer_capacity_check.
  /// THIS VALUE EXISTS NOWHERE IN PRODUCTION TODAY (census §4) — the capacity
  /// engine cannot ship until the owner enters it (prerequisite P-1).
  nominalVehicleCapacity Int
  maxCargoWeightLbs      Int?      // whole POUNDS, not money
  enclosed               Boolean   @default(false)
  inoperableCapable      Boolean   @default(false)
  deckLayout             Json?
  status                 String    @default("Active") // "Active" | "OutOfService"
  /// THE retirement tombstone, and the only one — see Truck.archivedAt.
  archivedAt             DateTime?
  createdAt              DateTime  @default(now())
  updatedAt              DateTime  @updatedAt

  org Organization @relation(fields: [orgId], references: [id], onDelete: Cascade)

  @@unique([orgId, id])
  /// Demoted for the same C-1 reason as Truck — real uniqueness is owned by
  /// "Trailer_orgId_unitNumber_active_key" / "Trailer_orgId_vin_active_key".
  @@index([orgId, unitNumber])
  @@index([orgId, vin])
  @@index([orgId, status])
}
```

Hand-written in the migration, never as `@@unique`:

```sql
CREATE UNIQUE INDEX "Truck_orgId_id_key"   ON public."Truck"("orgId", "id");
CREATE UNIQUE INDEX "Trailer_orgId_id_key" ON public."Trailer"("orgId", "id");

-- C-1 (DEFECT_LOG.md:37-39): a full unique on a soft-delete table burns the key
-- forever. Same shape the repo already solved for Settlement voided-reissue
-- (20260705000000_settlement_partial_unique_void/migration.sql:24,32-34).
CREATE UNIQUE INDEX "Truck_orgId_unitNumber_active_key"
  ON public."Truck"("orgId", "unitNumber") WHERE "archivedAt" IS NULL;
CREATE UNIQUE INDEX "Truck_orgId_vin_active_key"
  ON public."Truck"("orgId", "vin") WHERE "vin" IS NOT NULL AND "archivedAt" IS NULL;
CREATE UNIQUE INDEX "Trailer_orgId_unitNumber_active_key"
  ON public."Trailer"("orgId", "unitNumber") WHERE "archivedAt" IS NULL;
CREATE UNIQUE INDEX "Trailer_orgId_vin_active_key"
  ON public."Trailer"("orgId", "vin") WHERE "vin" IS NOT NULL AND "archivedAt" IS NULL;
```

Named CHECKs, mirrored by `as const` arrays in `src/lib/fleet-vocabulary.ts`:

```sql
CONSTRAINT "Truck_status_check"        CHECK ("status" IN ('Active','OutOfService'))
CONSTRAINT "Truck_ownershipType_check" CHECK ("ownershipType" IS NULL OR "ownershipType" IN ('Owned','Leased','OwnerOperator'))
CONSTRAINT "Truck_odometer_check"      CHECK ("odometer" IS NULL OR "odometer" >= 0)
CONSTRAINT "Trailer_status_check"      CHECK ("status" IN ('Active','OutOfService'))
CONSTRAINT "Trailer_trailerType_check" CHECK ("trailerType" IN ('CarHauler','Hotshot','Flatbed','Other'))
-- A zero- or negative-capacity trailer would make the capacity engine silently
-- block every trip on it rather than raise.
CONSTRAINT "Trailer_capacity_check"    CHECK ("nominalVehicleCapacity" >= 1)
CONSTRAINT "Trailer_weight_check"      CHECK ("maxCargoWeightLbs" IS NULL OR "maxCargoWeightLbs" > 0)
```

Do not add `currentDriverId` to either asset. Current usage is derived from active direct
assignments and trips.

### Composite tenant keys on existing parents (PR 1)

```sql
-- Driver carries only @@index([orgId]) (prisma/schema.prisma:1408-1410) and Vehicle
-- only @@unique([orgId,orderId,id]) / ([orgId,orderId,assignedLoadId,id]) (:254-256),
-- so Trip.driverId, DriverCompensationPolicy.driverId and VehicleMovement.vehicleId
-- cannot declare a composite FK at all -- and a single-column FK IS satisfiable
-- ACROSS TENANTS, because PostgreSQL referential-integrity checks always run with
-- row security disabled. RLS is not a backstop here.
-- Both are index builds over a SUPERSET of the primary key ("id" is already unique,
-- therefore ("orgId","id") is), so neither can fail on existing rows. They live in
-- this smallest migration so PR 2.1 is new tables only.
CREATE UNIQUE INDEX "Driver_orgId_id_key"  ON public."Driver"("orgId", "id");
CREATE UNIQUE INDEX "Vehicle_orgId_id_key" ON public."Vehicle"("orgId", "id");
```

## 5.2 Trip identity

```prisma
model Trip {
  id                   String    @id @default(cuid())
  orgId                String
  /// Allocated by the AppConfig ON-CONFLICT counter, key `trip_seq:{orgId}` —
  /// see the counter rule below. A CANCELLED TRIP'S NUMBER IS BURNED: the full
  /// unique is correct here precisely because the counter is monotonic and gaps
  /// are tolerated.
  tripNumber           String
  name                 String?
  status               String    @default("Planning") // mirrors Trip_status_check

  driverId             String?
  truckId              String?
  trailerId            String?
  dispatcherUserId     String?

  /// Runs are same-day in 95 % of production loads (census §3). plannedEndAt is
  /// retained for the 5 % tail, not as the normal case.
  plannedStartAt       DateTime?
  actualStartAt        DateTime?
  plannedEndAt         DateTime?
  actualEndAt          DateTime?

  startAnchorType      String?
  startAnchorName      String?
  startAnchorAddress   String?
  startAnchorLat       Float?
  startAnchorLng       Float?

  endAnchorType        String?
  endAnchorName        String?
  endAnchorAddress     String?
  endAnchorLat         Float?
  endAnchorLng         Float?

  plannedMiles         Int?      // whole MILES, not money
  actualMiles          Int?      // whole MILES, not money
  releasedAt           DateTime?
  driverAcknowledgedAt DateTime?
  allDeliveredAt       DateTime?
  /// The office close. THIS is the settlement period predicate (§12.1).
  completedAt          DateTime?
  cancelledAt          DateTime?
  cancellationReason   String?

  /// Single-column FK with onDelete: SetNull, mirroring Load.settledOn exactly
  /// (prisma/schema.prisma:527). The void release path is written for that shape
  /// (src/app/api/settlements/route.ts:275-282); diverging buys no safety because
  /// the settlement id is server-derived inside the finalize transaction.
  settledOnSettlementId String?
  version               Int      @default(0)
  createdAt             DateTime @default(now())
  updatedAt             DateTime @updatedAt

  @@unique([orgId, tripNumber])
  /// The composite identity every same-tenant child FK targets.
  @@unique([orgId, id])
  @@index([orgId, status, plannedStartAt])
  @@index([orgId, driverId, status])
  @@index([orgId, truckId, status])
  @@index([orgId, trailerId, status])
  @@index([orgId, settledOnSettlementId])
  /// Settlement assembly's trip pool predicate (§12.1). Without it, every draft
  /// scans Trip.
  @@index([orgId, driverId, status, completedAt])
}
```

Statuses (`Trip_status_check`, mirrored in `src/lib/trips/vocabulary.ts`):
`Planning | Ready | Released | InProgress | AllDelivered | Completed | Cancelled`.
`driverAcknowledgedAt` is a milestone, not a status.

### Trip number allocation

No counter primitive exists to reuse — zero `CREATE SEQUENCE`, `SERIAL` or
`@default(autoincrement())` anywhere in schema or migrations — and
`Settlement.statementNumber`'s FOR-UPDATE-plus-count needs a natural parent row an
org-wide number does not have. Therefore:

```text
Copy the AppConfig ON-CONFLICT counter (src/lib/invoice.ts:181,199-207) verbatim.
Key:      trip_seq:{orgId}
Gaps:     TOLERATED (same rationale invoice.ts states).
Position: THE LAST STATEMENT BEFORE THE TRIP INSERT. It holds the counter-row
          lock for the remainder of the transaction; placed first it serializes
          every trip creation in the org behind route geocoding and driver
          availability calls, pushing concurrent creates toward withOrg's 15s
          timeout (src/lib/with-org.ts:71-73).
Scope:    AppConfig has NO orgId column and NO RLS policy — it is the named
          C-6 #125 cross-tenant write vector. The org scope is the key string
          and has no database backstop. Say so in the migration header.
```

## 5.3 Trip membership

```prisma
model TripLoad {
  id               String    @id @default(cuid())
  orgId            String
  tripId           String
  loadId           String
  addedByUserId    String
  addedAt          DateTime  @default(now())
  /// Decision history. This repo retains decision history rather than
  /// overwriting it (prisma/migrations/20260804120000_needs_attention_phase1/migration.sql:127-132).
  removedByUserId  String?
  removedAt        DateTime?
  removalReason    String?

  /// NO @@unique([orgId, tripId, loadId]). The active partial index subsumes it,
  /// and a full key forces an upsert that DESTROYS removedByUserId / removedAt /
  /// removalReason on a legitimate re-add. The plan's own §15 test "soft-removed
  /// assignments do not block valid reassignment" cannot pass with the full key.
  @@unique([orgId, id])
  /// So VehicleMovement can reference TripLoad tenant-safely AND structurally
  /// agree with its own loadId.
  @@unique([orgId, id, loadId])
  @@index([orgId, tripId, loadId])
  @@index([orgId, tripId, removedAt])
  @@index([orgId, loadId, removedAt])
}
```

```sql
-- C-1: one ACTIVE membership per load; soft-removed rows are history and must not
-- occupy the key. Every hand-written partial unique in this repo carries a
-- `_key`/`_unique` suffix and a `public.` qualifier.
CREATE UNIQUE INDEX "TripLoad_active_load_key"
  ON public."TripLoad" ("orgId", "loadId")
  WHERE "removedAt" IS NULL;
```

**RULING: cancelling a trip MUST stamp `removedAt` on every one of its `TripLoad` rows
in the same transaction** — otherwise delivered loads are stranded between the two
settlement pools (§12.1) and the driver is silently never paid.

## 5.4 Ordered stops

```prisma
model TripStop {
  id                   String    @id @default(cuid())
  orgId                String
  tripId               String
  /// Positive integer. Ordering is BY sequence. The reorder writer emits a dense
  /// 1..N, but contiguity is not a constraint: a Cancelled/Skipped stop retains
  /// its slot as history, and a replacement can be inserted anywhere because the
  /// two-phase rewrite below can renumber freely.
  sequence             Int
  locationType         String?
  purpose              String?
  name                 String
  address              String?
  city                 String?
  state                String?
  postalCode           String?
  contactName          String?
  contactPhone         String?
  latitude             Float?
  longitude            Float?

  appointmentStart     DateTime?
  appointmentEnd       DateTime?
  plannedArrivalAt     DateTime?
  actualArrivalAt      DateTime?
  actualDepartureAt    DateTime?

  status               String    @default("Planned") // mirrors TripStop_status_check
  driverNotes          String?
  exceptionReason      String?
  createdAt            DateTime  @default(now())
  updatedAt            DateTime  @updatedAt

  @@unique([orgId, tripId, sequence])
  /// Target of VehicleMovement's composite pickup/delivery FKs — this is what
  /// makes "both stops belong to the same trip" structural rather than validated.
  @@unique([orgId, tripId, id])
  @@index([orgId, tripId, status])
}
```

Stop states: `Planned | EnRoute | Arrived | Working | Departed | Skipped | Cancelled`.

### RULING: sequence uniqueness and the only sanctioned reorder

**Settled in PR 2.1, not PR 4.2** — a schema decision the builder PR cannot work around.
Prisma `@@unique` emits a plain `CREATE UNIQUE INDEX`, checked row-by-row mid-statement
and non-deferrable, so the natural shift
(`UPDATE "TripStop" SET sequence = sequence + 1 WHERE sequence >= 2`) raises 23505 on
the **first** non-append reorder; the repo's only positional writer deliberately avoids
shifting (src/lib/p6/vehicle-writer.ts:208-218).

**Keep the immediate unique index. Mandate a TWO-PHASE reorder as the only sanctioned
shape, executed inside the trip advisory lock:**

```sql
-- statement 1: move every stop on the trip out of the target range
UPDATE "TripStop" SET "sequence" = "sequence" + 1000000
  WHERE "orgId" = $1 AND "tripId" = $2;
-- statement 2: write the final 1..N in the requested order
UPDATE "TripStop" SET "sequence" = $n WHERE "orgId" = $1 AND "id" = $stopId;  -- xN
```

`DEFERRABLE` is **rejected**: it would require
`SET CONSTRAINTS ... DEFERRED` as the first statement of every transaction touching the
table — an invisible, un-lintable requirement the next contributor will omit — and the
migration tree's only `DEFERRABLE` usage is CONSTRAINT TRIGGERs
(prisma/migrations/20260716230000_p6_canonical_writer_split/migration.sql:315-345), never
a unique constraint. **Required test:** a real-Postgres test permuting six stops in one
transaction; a mocked unit test cannot observe this class.

### Stop cancellation

**RULING: refuse to cancel or skip a `TripStop` that any non-removed `VehicleMovement`
references, unless the same transaction repoints those movements.** Server-side, inside
the trip advisory lock, with a test — a cancelled delivery stop otherwise makes
`AllDelivered` (hence `Completed`, hence payment) unreachable forever, and the capacity
timeline never decrements.

## 5.5 Vehicle execution

`VehicleMovement` is the load↔stop join — effectively one row per load at v1 (99.1 % of
loads carry one vehicle, census §2). The **table** ships with the trip spine because
nothing else connects a load to its two stops; the per-vehicle **surfaces** are deferred
(§10, §17).

```prisma
model VehicleMovement {
  id                 String    @id @default(cuid())
  orgId              String
  tripId             String
  tripLoadId         String
  loadId             String
  vehicleId          String
  pickupStopId       String
  deliveryStopId     String

  /// Derived DISPLAY value only. `removedAt` is THE tombstone — see below.
  status             String    @default("Planned")
  /// v1-UNUSED. No UI writes these; 0.9 % of loads carry >1 vehicle (census §2),
  /// so deck geometry has nothing to arrange. Retained as nullable columns so the
  /// deferred phase does not need a migration to start.
  deckPosition       String?
  loadingSequence    Int?
  unloadingSequence  Int?
  capacityUnits      Int       @default(1)

  pickedUpAt         DateTime?
  deliveredAt        DateTime?
  exceptionCode      String?
  exceptionNote      String?
  /// THE tombstone, and the only one. A doubled tombstone (removedAt AND
  /// status='Removed' as independent signals) drifts, and the partial index then
  /// guards the wrong one — the same C-1 shape this repo has already hit twice
  /// (Settlement void-reissue, Gmail revoked connection —
  /// docs/DEFECT_LOG.md:756,759).
  removedAt          DateTime?
  createdAt          DateTime  @default(now())
  updatedAt          DateTime  @updatedAt

  /// Demoted from @@unique: a removed movement must not burn the key. A vehicle
  /// reported missing at an auction lot and located at 16:00 has to be re-addable
  /// to the same trip without destroying the exception evidence.
  @@index([orgId, tripId, vehicleId])
  @@index([orgId, tripId, status])
  @@index([orgId, pickupStopId])
  @@index([orgId, deliveryStopId])
  @@index([orgId, loadId])
}
```

```sql
CREATE UNIQUE INDEX "VehicleMovement_active_vehicle_key"
  ON public."VehicleMovement" ("orgId", "tripId", "vehicleId")
  WHERE "removedAt" IS NULL;
```

**Every FK is composite and its exact column shape is specified here, not left to the
builder.** PostgreSQL referential-integrity checks always bypass row security, so a
single-column FK to another org's stop **inserts cleanly** and silently corrupts the
capacity timeline and the `AllDelivered` derivation:

```sql
FOREIGN KEY ("orgId","tripId","pickupStopId")
  REFERENCES public."TripStop"("orgId","tripId","id")   ON DELETE RESTRICT ON UPDATE CASCADE
FOREIGN KEY ("orgId","tripId","deliveryStopId")
  REFERENCES public."TripStop"("orgId","tripId","id")   ON DELETE RESTRICT ON UPDATE CASCADE
FOREIGN KEY ("orgId","tripLoadId","loadId")
  REFERENCES public."TripLoad"("orgId","id","loadId")   ON DELETE RESTRICT ON UPDATE CASCADE
FOREIGN KEY ("orgId","vehicleId")
  REFERENCES public."Vehicle"("orgId","id")             ON DELETE RESTRICT ON UPDATE CASCADE
FOREIGN KEY ("orgId","tripId")
  REFERENCES public."Trip"("orgId","id")                ON DELETE CASCADE  ON UPDATE CASCADE
```

The `(orgId, vehicleId)` FK is only expressible because PR 1 adds `Vehicle_orgId_id_key`.
The `(orgId, tripLoadId, loadId)` shape is what makes the two load paths structurally
unable to disagree. Every one of these is asserted in the DDL test by `conkey`/`confkey`/
`confdeltype`, the way `AttentionCommand_item_fkey` is asserted in
src/lib/rls-behavior-attention-ddl.test.ts:188-220.

Movement states: `Planned | ReadyForPickup | PickedUp | OnDeck | DeliveryException |
Delivered | Removed`. `Transferred` is **removed from v1** — see invariant 4 and §17.

## 5.6 Command and idempotency ledger

```prisma
model TripCommand {
  id                String    @id @default(cuid())
  orgId             String
  tripId            String
  requestId         String
  command           String
  channel           String
  actorUserId       String?
  actorDriverId     String?
  /// Recorded for audit. EXCLUDED from the intent comparison — see payloadHash.
  deviceId          String?
  clientTimestamp   DateTime?
  locationLat       Float?
  locationLng       Float?
  expectedVersion   Int?
  versionAfter      Int?
  payloadHash       String
  result            Json?
  createdAt         DateTime  @default(now())

  @@unique([orgId, requestId])
  @@index([orgId, tripId, createdAt])
}
```

**`payloadHash` covers a canonical subset, defined here and tested:**

```text
HASHED:   command + tripId + stopId + movementId + the business fields that
          determine the effect
EXCLUDED: clientTimestamp, location, deviceId, and any client-generated retry
          metadata — these are recorded on the row for audit and never
          participate in the intent comparison.
```

The repo's precedent compares specific business fields, not a hash
(`if (replay.loadId !== loadId || replay.command !== input.command) return { ok: false,
reason: "idempotency_collision" }`, src/lib/mobile/workflow-server.ts:198-199); a naive
whole-body hash makes an outbox retry — re-stamped timestamp, refreshed GPS fix — report
a hard collision on a command that succeeded. Required tests: same requestId with
drifted GPS + later clientTimestamp **replays the stored result byte-identically**; same
requestId against a different movementId **collides**.

Reliability shape, matching mobile load execution:

```text
advisory lock on `${orgId}:trip:${tripId}`   ← FIRST, always
advisory lock on `${orgId}:${requestId}`     ← replay collapse, second key
replay detection on (orgId, requestId)
collision detection on the canonical payloadHash
one-statement CAS on (id, orgId, version, status)
audit write
exact response replay
```

`$executeRaw` only, per invariant 14.

## 5.7 Compensation

### `DriverCompensationPolicy`

```prisma
model DriverCompensationPolicy {
  id               String    @id @default(cuid())
  orgId            String
  driverId         String
  executionScope   String    // "Trip" | "Direct"; mirrors DriverCompensationPolicy_scope_check
  basis            String    // mirrors DriverCompensationPolicy_basis_check

  /// THE DRIVER'S SHARE in basis points (0-10000). Driver.marginPercent is the
  /// COMPANY'S KEEP as Float 0-100. The two have OPPOSITE polarity. Convert only
  /// through the named converter beside companyCutToDriverPay in src/lib/margin.ts —
  /// never an inline bps/100.
  percentBps       Int?
  flatCents        Int?
  perVehicleCents  Int?
  perMileCents     Int?
  perStopCents     Int?

  effectiveFrom    DateTime
  effectiveTo      DateTime?
  createdAt        DateTime  @default(now())
  updatedAt        DateTime  @updatedAt

  /// Composite tenant key so TripCompensation.policyId can be a composite FK.
  @@unique([orgId, id])
  @@index([orgId, driverId, executionScope, effectiveFrom])
}
```

```sql
CREATE UNIQUE INDEX "DriverCompensationPolicy_active_scope_key"
  ON public."DriverCompensationPolicy" ("orgId","driverId","executionScope")
  WHERE "effectiveTo" IS NULL;

-- Modelled on SettlementLine_cod_shape_check: a kind→required-columns invariant.
CONSTRAINT "DriverCompensationPolicy_shape_check" CHECK (
  ("basis" <> 'PercentGross' OR "percentBps"      IS NOT NULL) AND
  ("basis" <> 'FlatPerTrip'  OR "flatCents"       IS NOT NULL) AND
  ("basis" <> 'FlatPerLoad'  OR "flatCents"       IS NOT NULL) AND
  ("basis" <> 'PerVehicle'   OR "perVehicleCents" IS NOT NULL) AND
  ("basis" <> 'PerMile'      OR "perMileCents"    IS NOT NULL) AND
  ("basis" <> 'PerStop'      OR "perStopCents"    IS NOT NULL)
)
CONSTRAINT "DriverCompensationPolicy_percent_check"
  CHECK ("percentBps" IS NULL OR ("percentBps" BETWEEN 0 AND 10000))
```

Bases: `PercentGross | FlatPerTrip | FlatPerLoad | PerVehicle | PerMile | PerStop |
Hybrid | Manual`. Basis points, never a new floating-point percentage.

The shape CHECK is load-bearing: without it, `roundCents(gross * null / 10000)`
evaluates to 0 without throwing (`Number.isFinite(0)` is true), confirming a trip at
`driverPayCents = 0` for a real run.

**One exported resolver.** Preview and confirm call the same function in
`src/lib/trips/compensation.ts` so they can never disagree — two independent resolutions
is how the office confirms an amount its own preview never showed.

**An unresolvable policy on a non-`Manual` basis THROWS a typed error mapped to 409,
never falling back to `Driver.marginPercent`.** Cross-org `policyId` is *writable* (RI
bypasses RLS) but *unreadable* (RLS filters it), so the null branch is reachable in
production; a silent fallback pays the wrong basis and records a `policyId` the org can
never resolve.

### Relationship to `Driver.marginPercent`

Draft v0 never mentioned `marginPercent` — the field that currently determines every
driver's pay (prisma/schema.prisma:1362; src/lib/money.ts:214-230, consumed at
src/app/api/loads/route.ts:263-266 and src/lib/loads/create.ts:193-196). Production
spread: 0 %×1, 12 %×9, 30 %×2, 63 %×1, 70 %×6 (census §4) — genuinely different
commercial relationships, the real justification for `executionScope`.

```text
POLARITY   percentBps  = the DRIVER'S share, basis points 0-10000
           marginPercent = the COMPANY'S keep, Float 0-100
           Convert only via the named converter in src/lib/margin.ts.

PRECEDENCE A DriverCompensationPolicy with executionScope='Trip' wins for
           trip-executed loads. marginPercent wins for direct loads.
           The two are NEVER mixed in one computation.

PUSH-DOWN  Confirmed trip pay is NOT pushed down into LoadCompensation.driverPayCents
           at v1. Consequence, stated rather than discovered: per-load margin
           analytics are knowingly wrong for trip loads, so trip-load rows are
           GATED OUT of cockpit-engine's margin reporting until §12 is live.
           If push-down is ever adopted it must use splitCents (so Σ load pay ===
           trip pay exactly) plus a pre-check that no load's share exceeds its
           allocatedGrossCents, returning a 409 naming the offending load rather
           than letting LoadCompensation's netProfitCents >= 0 CHECK raise a bare
           23514 into a generic 500.

ARITHMETIC Every bps→cents multiply routes through money.roundCents; every
           gross/pay pair through settleManual. No inline arithmetic in
           economics.ts.
```

### `TripCompensation`

```prisma
model TripCompensation {
  id                   String    @id @default(cuid())
  orgId                String
  tripId               String
  /// Composite FK to DriverCompensationPolicy(orgId, id).
  policyId             String?
  status               String    @default("Draft") // "Draft" | "Confirmed" | "Voided"

  grossBasisCents      Int
  vehicleCount         Int       // count, not money
  /// Whole MILES, NOT money. Every money column in this schema ends in `Cents`;
  /// an Int that is not money carries this comment. The draft's `mileageBasis`
  /// read as either miles or a per-mile cent rate.
  mileageBasisMiles    Int?
  stopCount            Int       // count, not money
  driverPayCents       Int
  /// SIGNED. A guaranteed day rate on a low-value run is legitimately negative.
  contributionCents    Int
  calculationSnapshot  Json

  confirmedAt          DateTime?
  voidedAt             DateTime?
  createdAt            DateTime  @default(now())
  updatedAt            DateTime  @updatedAt

  /// NO field-level @unique on tripId and NO full @@unique([orgId, tripId]).
  /// Invariant 11 mandates void-and-reissue; two overlapping full uniques make it
  /// impossible, and the only escape is UPDATE in place, which destroys the
  /// calculationSnapshot the voided statement was derived from.
  @@unique([orgId, id])
  @@index([orgId, tripId])
  @@index([orgId, status])
}
```

```sql
-- Exact precedent: Settlement_active_period_key
-- (20260705000000_settlement_partial_unique_void/migration.sql:24,32-34).
CREATE UNIQUE INDEX "TripCompensation_active_trip_key"
  ON public."TripCompensation" ("orgId","tripId")
  WHERE "status" <> 'Voided';

CONSTRAINT "TripCompensation_status_check"
  CHECK ("status" IN ('Draft','Confirmed','Voided'))
-- Deliberately NOT a non-negative contribution check. settleManual THROWS when
-- driverPay > gross (src/lib/money.ts:247) and LoadCompensation's CHECK forbids
-- negative net (20260716160000_p6_order_vehicle_phase1/migration.sql:234-241);
-- copying either onto TripCompensation makes a guaranteed-day-rate trip —
-- $1,200 flat against $900 of low-value dealer moves — unrepresentable at the DB
-- layer, and the office cannot close a legitimate run.
CONSTRAINT "TripCompensation_amounts_check"
  CHECK ("driverPayCents" >= 0 AND "grossBasisCents" >= 0)
```

`contributionCents` is **signed** and deliberately does not route through the `settle*`
family; its helper goes in `src/lib/money.ts` beside `settleCarryForward` (the signed,
safe-integer-checked precedent), never as inline subtraction in `economics.ts`.

### `TripCompensationLoad` — freezing membership with the money

Trip gross is a live Σ over **active** TripLoads (§11.2) while `grossBasisCents` freezes
at confirm, and nothing records **which** memberships funded a snapshot. The active
partial unique forbids two *simultaneous* memberships, not two *sequential* ones — a
load soft-removed from trip A after A's compensation confirms, then added to trip B,
funds two confirmed compensations with nothing detecting it.

```prisma
model TripCompensationLoad {
  id                          String   @id @default(cuid())
  orgId                       String
  tripCompensationId          String
  loadId                      String
  /// The exact allocatedGrossCents that funded this compensation, frozen with it.
  allocatedGrossCentsAtConfirm Int
  /// Stamped in the SAME transaction that voids the parent TripCompensation.
  /// A partial index cannot contain a subquery, so the parent's Voided state is
  /// mirrored onto this row rather than joined to.
  voidedAt                    DateTime?
  createdAt                   DateTime @default(now())

  @@unique([orgId, id])
  @@index([orgId, tripCompensationId])
  @@index([orgId, loadId])
}
```

```sql
-- A load's gross may fund AT MOST ONE live trip compensation.
CREATE UNIQUE INDEX "TripCompensationLoad_active_load_key"
  ON public."TripCompensationLoad" ("orgId","loadId")
  WHERE "voidedAt" IS NULL;
```

Rows are written in the **same transaction** as the confirm. **Confirming a
`TripCompensation` FREEZES membership**: `TripLoad` add/remove on that trip 409s until the
compensation is voided; voiding the compensation stamps `voidedAt` on its
`TripCompensationLoad` rows and releases them.

## 5.8 Vocabulary modules

```text
src/lib/fleet-vocabulary.ts   TRUCK_STATUSES, TRUCK_OWNERSHIP_TYPES,
                              TRAILER_STATUSES, TRAILER_TYPES + zod schemas
src/lib/trips/vocabulary.ts   TRIP_STATUSES, TRIP_STOP_STATUSES,
                              MOVEMENT_STATUSES, COMPENSATION_STATUSES,
                              COMPENSATION_BASES, EXECUTION_SCOPES + zod schemas
```

Both are **zero-server-import** (`zod` only), carry the house lockstep comment naming
the owning migration, and are covered by a **lockstep gate test** that regexes each
`CHECK ("<col>" IN (...))` body out of the migration file and deep-equals it against the
`as const` array — converting validation.ts:37-42's lockstep comment into a CI gate for
the first time in this repo.

---

# 6. Required changes to existing models

## `Load`

```prisma
truckId   String?   // composite FK (orgId, truckId)   → Truck(orgId, id),   onDelete: Restrict
trailerId String?   // composite FK (orgId, trailerId) → Trailer(orgId, id), onDelete: Restrict
```

Direct Load mode only. For trip loads, effective equipment comes from the trip.
`Load.driverId` continues to project from `Trip.driverId`, but **only through the
canonical assignment path defined in §3.2** — never a column write — and direct
reassignment is blocked while an active `TripLoad` exists.

## `Driver`

Keep `truckNumber`, `trailerType`, `unitCount`, `weeklyCarCapacity` for compatibility;
mark them legacy once Truck and Trailer exist. 4 of 19 drivers carry `truckNumber`,
**0** carry `trailerType` or `unitCount` (census §4) — "suggest equipment from legacy
Driver fields" is a near no-op, not a deliverable. Add the composite tenant key (PR 1):

```prisma
/// Composite tenant key: Trip.driverId and DriverCompensationPolicy.driverId
/// reference (orgId, id) rather than id alone. PostgreSQL FK checks bypass row
/// security, so a single-column FK would be satisfiable ACROSS tenants.
@@unique([orgId, id])
```

## `Vehicle`

```prisma
/// Composite tenant key for children that know a vehicle but NOT its order —
/// VehicleMovement. Vehicle's other composite keys all require orderId, which a
/// trip-scoped row would have to denormalize and keep in sync forever.
@@unique([orgId, id])
```

## `DriverExpense`

```prisma
tripId String?   // ON DELETE SET NULL — the existing money-claim rationale
                 // (20260730010000_mobile_finance_phase7/migration.sql:76-80)
@@index([orgId, tripId])
```

**Nothing else.** Reimbursements are scoped OUT of every trip phase (§11.3), and the
table has **0 rows in all of production** (census §5).

Aggregation, when it eventually matters, is a **UNION BY `DriverExpense.id` in ONE
query** — `where: { orgId, status: 'Approved', OR: [{ tripId: T }, { loadId: { in:
activeTripLoadIds } }] }` — with a unit test on a row carrying both keys: separate sums
double-count that row, and `{tripId}` alone misses every load-scoped mobile filing.

## `PtiInspection`

```prisma
truckId              String?   // composite FK → Truck(orgId, id)
trailerId            String?   // composite FK → Trailer(orgId, id)
tripId               String?   // composite FK → Trip(orgId, id)
truckLabelSnapshot   String?
trailerLabelSnapshot String?
```

The existing model identifies the driver and a free-text `equipmentLabel` whose own
comment says "no Truck/Trailer entity exists yet" (prisma/schema.prisma:3106-3109);
trip readiness needs durable asset relationships. **No historical backfill exists:
`PtiInspection` has 0 rows (census §4).** The forward rule still applies and is tested —
`PtiDefect` reaches equipment only through `PtiInspection`, so **an Open `OutOfService`
`PtiDefect` whose inspection has no `truckId` blocks Ready** until an operator resolves
the attribution.

## `SettlementLine`

```prisma
tripId String?   // single-column FK → Trip(id), onDelete: SetNull
```

The draft's "Extend kind: load / trip / …" bullet is **deleted** — `kind` is the sign
discriminator, and the extension is PR 0-A (§14), a standalone prerequisite touching no
trip code. DB invariant, tested:

```text
kind ∈ EARNING_KINDS:
  kind='load' → loadId present, tripId absent
  kind='trip' → tripId present, loadId absent
```

Census §6 confirms today's `kind` values are exactly `load | advance | cod-collected |
deduction` (`trip` is the only addition) and that no `tripId` column exists. The table
already carries `sourceType`, `sourceSnapshot` (jsonb), `policySource` and
`overrideReason` — **reuse them for the trip line** rather than inventing a parallel
snapshot mechanism. Trip settlement extends the existing `Load.settledOnSettlementId`
double-pay guard (§12.2); it does not replace it.

---

# 7. Trip lifecycle

## Planning

Allowed: add/remove loads and anchors, reorder stops, assign driver/truck/trailer, edit
appointments, recalculate route and economics. No driver notification. **Membership in
Planning is an itinerary overlay that does not touch `LoadWorkflow`** (invariant 8) —
otherwise building a trip destroys the unstarted direct workflows of real freight.

## Ready

A trip may enter Ready only when all of the following hold. Each is evaluated
server-side inside the trip advisory lock, on state re-read within the lock:

* At least one active load exists.
* Every active vehicle has a pickup stop and a delivery stop **on this trip** (structural
  via the composite FK, §5.5).
* Every pickup precedes its delivery.
* Driver, truck and trailer are assigned; driver and equipment are active.
* **No load whose driver pay is already settled** — `settledOnSettlementId` set OR any
  earning-kind `SettlementLine` references it — may be added to or released on a trip
  (otherwise a load settled direct in March is paid again on a May trip).
* No load is simultaneously in another active trip.
* No load has an already-started Direct Load workflow.
* **Capacity:** evaluated only if `Trailer.nominalVehicleCapacity` is present — it exists
  nowhere in production (census §4), so until P-1 completes the rule does not evaluate
  and does not block. When present, exceeding nominal capacity blocks Ready unless an
  owner/admin supplies an override reason, enforced by `requireRole` on the server.
* **PTI:** `PtiInspection` has **0 rows in production** (census §4). The rule is
  explicitly *skip when no PTI record exists for the shift* — neither vacuously passing
  nor unconditionally blocking. Both behaviours are tested.

## Released

Release must, in this order:

1. Take `takeAdvisoryXactLock(tx, \`${orgId}:trip:${tripId}\`)`.
2. CAS the trip on `(id, orgId, version, status ∈ {Ready})`, affected count exactly 1.
3. Re-run every readiness rule against state read **inside** the lock.
4. Snapshot the released plan.
5. Project the driver to child loads **through the canonical assignment path** (§3.2):
   `set_config('app.p6_canonical_write','on', true)` or route via `src/lib/p6/`; call
   `workflowReassignmentDecision` per load and **refuse the whole release with a 409
   listing blockers** rather than partially projecting; call
   `reconcileAssignedWorkflow`; resolve the money question per the §5.7 push-down ruling.
6. Write the idempotent release command (`TripCommand`, canonical `payloadHash`).
7. Notify the driver — **exactly one** trip-release notification, not N per-load pushes.
8. Stamp `releasedAt`.

Required DB test: a release whose child load sits on a **shared Order** succeeds instead
of raising `P6 shared Order aliases require the canonical writer`.

## InProgress

Begins when the driver departs the start anchor or arrives at the first active stop.
Once InProgress: load removal is restricted; stop reordering behind the current stop is
prohibited; driver/truck/trailer replacement creates a new trip; new pickups arrive only
through a formal amendment; and a stop referenced by any non-removed movement cannot be
cancelled without repointing those movements in the same transaction (§5.4).

## AllDelivered

System-derived when every active `VehicleMovement` is `Delivered` or `Removed`. This does
**not** mark the trip Completed.

## Completed

Office-controlled close after review of BOL/POD completeness, condition reports
(deferred scope, §10), open damage exceptions, COD evidence, actual mileage and trip
compensation. An owner/admin may override a non-safety closeout warning with a required
reason; undelivered vehicles and critical safety exceptions are not overridable.
`completedAt` is the settlement period predicate (§12.1).

## Cancelled

Cancelling a trip **stamps `removedAt` on every `TripLoad` in the same transaction**
(§5.3), returning its delivered loads to the direct pool. A confirmed `TripCompensation`
on a cancelled trip must be explicitly voided; the two are separate audited actions.

---

# 8. Web experience

## 8.1 Route structure

```text
/trips
/trips/[id]
```

`/fleet` CRUD screens are **not built** — production has 4 truck numbers and 0 trailers
(census §4). Fleet assets are created inline from a thin selector on the trip assignment
surface (§8.5).

Nav registration is data-only: append to the flat `NAV: NavItem[]` in src/lib/nav.ts:27-42,
which lights up the antd shell's Menu builder, the legacy shell and the ⌘K palette at
once; `nav-integrity.test.ts` fails if an href has no matching route, so the route lands
in the same PR.

Do not add Trip mode inside `dispatch-board.tsx` — pinned at 741 lines by the LOC
ratchet (scripts/check-loc.mjs:50), it cannot grow by one line without failing CI.

## 8.2 `/trips` command board

Header metrics: active trips, trips awaiting release, unplanned loads, trucks/trailers
available, trips with exceptions. **"Vehicles currently onboard" and "unplanned
vehicles" are dropped** — 99.1 % of loads carry one vehicle (census §2), so the vehicle
count is the load count.

### Left rail: unplanned freight

Eligibility:

```text
Load.status not Cancelled or Delivered
No active TripLoad
No started Direct Load workflow
Not already settled (settledOnSettlementId null AND no earning-kind line)
Not already directly dispatched, unless the user explicitly chooses Move to Trip
```

Each card: load number, broker, origin → destination, pickup window, gross, readiness
warnings, Add to Trip. Vehicle count is shown only when > 1.

### Center: trip cards

Trip number and status; driver, truck, trailer; stops as an ordered horizontal timeline;
loads and their brokers; planned miles when available (see §8.4 coverage rule); gross and
estimated driver pay; exceptions; release or open.

### Right drawer

```text
Summary
Stops & manifest
Loads
Documents
Financial
Activity
```

The `Expenses` tab is deferred with §11.3 (`DriverExpense` = 0 rows, census §5).

## 8.3 Day-run builder

```text
┌ Unplanned freight ┐ ┌ Ordered stop canvas ┐ ┌ Run summary          ┐
│ loads for a driver│ │ drag-and-drop stops │ │ onboard count        │
│ and a pickup day  │ │ pickup/delivery     │ │ gross / est. pay     │
│ readiness         │ │ anchors             │ │ capacity (P-1 gated) │
└───────────────────┘ └─────────────────────┘ └──────────────────────┘
```

The builder's primary affordance is **"build a trip from this driver's day"**: select a
driver and a `pickupDate` and the builder proposes the run from loads that already share
them. That is the shape 487 of 539 driver-days already have (census §3). Grouping keys on
`pickupDate` only — 24 loads carry `deliveryDate` before `pickupDate` (census §3) and the
builder must not inherit that defect.

Drag-and-drop uses the existing hand-rolled pattern on bare `DndContext`:
**`@dnd-kit/sortable` is not installed** — only `@dnd-kit/core ^6.3.1` and
`@dnd-kit/accessibility ^3.1.1` are declared (package.json:40-41) — and all three
existing DnD surfaces (`dispatch-board-kanban.tsx`, `dispatch-week-board.tsx`,
`payments-board.tsx`; six files import `@dnd-kit` in total) hand-roll reorder. Adding a
package is a locked-stack decision. The builder canvas is lazy-loaded via `next/dynamic`
with `ssr: false`, matching dispatch-board.tsx:39-69. Reorder logic lives in
`src/lib/trips/stop-order.ts`, never in a React component, persists through the
two-phase rewrite of §5.4, and follows the `useBoardOrder` precedent — pure plan
function plus optimistic snapshot/rollback (src/lib/hooks/use-board-order.ts:1-30).

## 8.4 Trip plan engine — and what it may not compute yet

`src/lib/trips/` is the single authority for these outputs (§13 owns module layout).
Ships with the builder:

```text
Onboard count after each stop        capacity.ts   (needs only movements)
Peak onboard count                   capacity.ts
Trip gross                           economics.ts  (Σ allocatedGrossCents)
Gross per load                       economics.ts
Estimated driver pay                 compensation.ts
Estimated contribution               economics.ts
```

**Blocked behind named prerequisites** — except P-2, which the 2026-08-22 Mapbox slice
closed:

| Output | Missing input | Prerequisite |
| --- | --- | --- |
| Deadhead miles, empty-slot miles, capacity-mile utilization, total route miles | **Available for the current Trip plan.** `route-plan-server.ts` reads the tenant-scoped stop snapshot; `mapbox-navigation-server.ts` obtains per-leg road distance and geometry from Mapbox Directions; `route-plan.ts` joins those legs to the deterministic capacity timeline. Any missing or invalid stop coordinate returns the exact missing-stop list instead of a partial or zero-valued metric. | **P-2 CLOSED.** The result is an on-demand planning projection, not a write to `Load.distanceMiles`, `Trip.plannedMiles`, or `LaneDistance`; route geometry is not stored. |
| Onboard weight after each stop | `Vehicle.vehicleWeight` is a **`String?` free-text column** (prisma/schema.prisma:238) while the `Trailer.maxCargoWeightLbs Int?` added by PR 1 (prisma/schema.prisma:1492) is numeric — there is nothing numeric to sum on the vehicle side | **P-3:** add `Vehicle.vehicleWeightLbs Int?` with a parse-and-backfill from the free-text column and an unparsed-rows report |
| Capacity gate | `Trailer.nominalVehicleCapacity` exists nowhere in production (census §4) | **P-1:** owner enters trailer capacities |

**`?? 0` and `|| 0` are forbidden by name on every one of these quantities** (C-5): a
rail rendering 0 deadhead and 100 % utilization fabricates the number a load-acceptance
decision rests on, and the same `?? 0` under `perMileCents` silently underpays a driver.

Implemented P-2 formula:

```text
capacity-mile utilization
= Σ(onboard vehicles × segment miles) ÷ Σ(trailer capacity × segment miles)
```

## 8.5 Fleet asset entry

A thin selector on the trip assignment panel: search existing trucks/trailers or create
inline from a four-field form (unit number, type, capacity, status), server-enforced by
`requireRole`. Replaces the draft's `/fleet` CRUD phase.

## 8.6 UI constraints (hard)

* antd-native from the first line. Import from `@/components/kit/*` and `antd` only,
  never `@/components/ui/*`. The burndown ratchet asserts `measured <= baseline` where the
  baseline is 120 (src/lib/antd-migration-guard.test.ts:120-124), so a single legacy-kit
  import in a new file fails CI on a test the trip author has never read.
* Tables use `DataTableV2` from `@/components/kit/data-table`. It has one consumer today,
  so trips is its first real product adoption — budget for parity gaps.
* Drawers use antd `<Drawer>` with the aria-label/aria-labelledby shape
  `src/components/kit/runtime-boundaries.test.ts:93-112` pins.
* Every new file ≤ 600 LOC. **No new `check-loc` allowlist entries** — the ratchet only
  tightens.
* Exactly one antd `ConfigProvider` exists app-wide, enforced by
  `src/theme/single-config-provider.test.ts`. No family-local theme override.

---

# 9. Mobile architecture — IMPLEMENTED AND TESTED BEHIND PILOT

The original production census showed why broad enablement required caution:

```text
LoadWorkflow           4 rows   (2 Completed, 2 VinVerified)
LoadWorkflowCommand   22 rows
MobileDevice           3 rows
MobileFinanceCommand   0 rows
CodCollection          0 rows
DriverExpense          0 rows
```

The owner later authorized the native journey despite that baseline. It now ships behind
pilot controls with a composite Today/Trip/Stop read model, tenant-and-user-scoped
offline command queues, exact receipt/CAS replay, Trip-scoped inspection and COD
evidence, route geometry, and cold/live notification deep links. **P-5 is closed. G-6 is
a rollout measurement, not an implementation veto. P-4 remains open:** no passing run is
recorded in `docs/mobile/phase-5/PHYSICAL_DEVICE_GATE.md`, so the write journey must not
be broadly enabled or called production-graduated. Server and simulator tests do not
claim that physical gate passed.

## 9.1 Preserve Direct Load mode

Do not change `DriverWorkflowView` or the current load command state machine.
`src/lib/mobile/workflow-contract.ts` is genuinely shared by native and server and carries
strict transition and evidence contracts.

## 9.2 The implemented contract boundary

The Trip wire source of truth is the zero-server-import
`src/lib/mobile/trip-work-contract.ts`. The server projection derives from it and native
strictly validates the response before snapshotting it. This avoids reproducing the
legacy three-declaration `MobileLoad` pattern.

## 9.3 Implemented scope and remaining graduation gate

Read-only Today, Trip detail, ordered Stop workspaces, validated offline snapshots, and
cached-data-on-error behavior are implemented. Execution then adds acknowledge/start,
arrive/depart, per-movement pickup/delivery, inspection, COD, durable offline replay and
push deep links. Runs remain same-day (95 %, census §3), so there is no multi-day
download design. P-4 alone blocks broad write graduation.

Capabilities to add to the shared role-to-capability module when the surfaces exist:

```text
trips.view      trips.manage      trips.execute
fleet.view      fleet.manage
```

`trips.enabled` and `capacityOverrideRoles` are enforced **server-side in route
handlers**, not by hiding a nav item (C-2).

---

# 10. Multi-vehicle inspection and documents — SAFE EXECUTION IMPLEMENTED; RICH PACKETS DEFERRED

The baseline remains small: **13 of 1,526 loads carry more than one vehicle (0.9 %), and
`LoadInspection` has 4 rows in all of production, all four carrying a `vehicleId`**
(census §2, §5). That no longer justifies unsafe single-vehicle assumptions. Trip
execution now binds every pickup/delivery signature to the exact Trip, stop, movement,
vehicle and driver; final-load custody rechecks the complete active manifest; and the
two-VIN COD path requires cash evidence only on the final sibling delivery. The durable
offline replay and reassignment-hostility tests cover those rules.

What remains deferred behind §14 gate G-9 is the richer condition-report/document
product below—not safe multi-vehicle execution. When that phase unblocks, expand the
existing evidence model compatibly:

```prisma
model VehicleConditionReport {
  id                  String    @id @default(cuid())
  orgId               String
  inspectionId        String
  vehicleId           String
  phase               String
  status              String    @default("Draft")

  vehicleInfoSnapshot String?
  vinSnapshot         String?
  lotNumberSnapshot   String?

  odometer            Int?      // whole MILES, not money
  conditions          String?
  comments            String?
  keysCount           Int?
  remotesCount        Int?
  headrestsCount      Int?

  completedAt         DateTime?
  clientMutationId    String?
  createdAt           DateTime  @default(now())
  updatedAt           DateTime  @updatedAt

  @@unique([orgId, id])
  @@unique([orgId, inspectionId, vehicleId, phase])
  @@index([orgId, vehicleId])
}
```

**Composite FK prerequisites, or this table repeats the §5.5 cross-tenant defect:**
`inspectionId` targets `LoadInspection`, which carries only `@@index([orgId, loadId])` and
`@@index([orgId, vehicleId])` — **no `@@unique([orgId, id])`** (prisma/schema.prisma:629-631) —
so `LoadInspection` needs the composite key added in the same migration; `vehicleId` uses
the `Vehicle_orgId_id_key` added in PR 1.

Compatibility behaviour:

```text
Single-vehicle load (99.1 % of production): current fields, current UI.
Multi-vehicle load:                          VehicleConditionReport children.
Completed legacy inspection:                 render legacy fields.
Completed new inspection:                    render immutable snapshots.
```

Generated documents, when this unblocks: vehicle condition report, multi-unit BOL, trip
manifest, VIN barcode sheet, pickup/delivery and completed-trip packets. **A trip
manifest is internal operational evidence; the customer-facing BOL remains organized by
Load/Order.** VIN capture is a **soft gate at v1** with a recorded override reason —
only 715 of 1,549 vehicles carry a full 17-character normalized VIN (census §2), so a
hard scan-to-confirm would fail on roughly half of today's cargo.

---

# 11. Trip billing and financial controls

## 11.1 Trip billing summary

Derived only:

```text
Total trip gross
Unbilled amount
Invoiced amount
Paid amount
Missing POD/BOL amount
COD amount
Open AR amount
```

Never store a single authoritative trip billing status — cross-broker runs are the norm
(188 of 487 multi-load driver-days span 2 brokers, 68 span 3, 14 span 4, census §3).

## 11.2 Trip gross

```text
Trip gross = Σ over active TripLoad of LoadCompensation.allocatedGrossCents
```

**The draft's `operationalMoney` fallback path is deleted** — `LoadCompensation` covers
**1,526 of 1,526 loads (100 %)** with `allocatedGrossCents` confirmed (census §6), so
the P6 compatibility branch guards a case that does not occur. Keep the throw: a missing
or null compensation column **raises `MoneyError`**, never `?? 0` / `|| 0` (C-5) —
`operationalMoney`'s existing contract already does this (src/lib/load-money.ts).

## 11.3 Trip expenses — SCOPED OUT

**`DriverExpense` has 0 rows in all of production. `MobileFinanceCommand` has 0.
`CodCollection` has 0** (census §5). Trip expenses extend a table that has never received
a single row.

Scope: `DriverExpense.tripId` (nullable, `ON DELETE SET NULL`, `@@index([orgId, tripId])`)
lands with the schema so no later migration is needed. **No expense UI, no reimbursement
handling, no expense component of trip contribution ships in any trip phase.**

**Named prerequisite for any future reimbursement work** (not a trip deliverable — O-5):

* `DriverExpense` has **no payer discriminator**, and its own doc block states that
  approval "does not itself move money" (prisma/schema.prisma:1018-1025).
* It has **no `settledOnSettlementId` equivalent** and **no code path turns an approved
  expense into a `SettlementLine`**.
* Every non-earning `kind` is **subtracted** (src/lib/settlement.ts:89) — a naive
  reimbursement line pays negative, and a chargeback recorded as an expense moves money
  the wrong way twice.

A `payer` column changes the semantics of a live money table and belongs to a
reimbursement PR with its own backfill decision — not smuggled into a trip migration.

## 11.4 Trip contribution

```text
Trip contribution = Trip gross − confirmed trip driver pay
```

Expense terms are **absent at v1** (§11.3 is scoped out); when reimbursements land the
formula gains `− Σ(payer='company') − Σ(payer='driverReimbursable')
+ Σ(payer='driverChargeback')`, and not before. Labelled **Contribution**, never
accounting net profit; `contributionCents` is signed (§5.7) and no CHECK forbids a
negative value.

## 11.5 What trip pay does NOT do at v1

Confirmed trip pay is **not** pushed down into `LoadCompensation.driverPayCents`
(§5.7 push-down ruling). Stated consequence: per-load margin analytics are knowingly
wrong for trip loads, and trip-load rows are gated out of `cockpit-engine`'s margin
reporting until that ruling changes.

---

# 12. Trip-based settlements

**Phase 11 cannot ship without PR 0-A and PR 0-B. Not "should not" — cannot.** PR 0-A
converts the sign discriminator; without it every trip earning subtracts. PR 0-B frees the
name `Trip` in the settlement layer; without it the statement builder has two
incompatible meanings for one word.

## 12.1 Draft assembly

Two source pools:

```text
Direct-load source
  Delivered loads
  settledOnSettlementId = null
  deliveryDate ∈ [periodStart, periodEnd]  (existing null→createdAt fallback)
  NOT excluded by the trip predicate below

Trip source
  Trip.status = 'Completed'
  Trip.completedAt ∈ [periodStart, periodEnd]
  TripCompensation status = 'Confirmed'
  Trip.settledOnSettlementId = null
```

**(1) The trip pool is windowed on `Trip.completedAt`** — the office close is when the
pay is earned and reviewable. The draft's trip pool had no period predicate, while every
existing source is windowed (`collectDeliveredLoadPay` filters
`deliveryDate ∈ [periodStart, periodEnd]`, src/lib/settlement.ts:131-134). Same
null-fallback discipline; indexed by `@@index([orgId, driverId, status, completedAt])`
(§5.2). *Rationale:* unwindowed, a corrective May statement pulls a June trip, and the
ledger's `previous.periodEnd >= current.periodStart` guard
(src/lib/settlement-ledger.ts:80) locks June earnings inside a May statement with no
legal transition out.

**(2) The exclusion predicate is written in POSITIVE form.**

```ts
// Direct-load pool exclusion — NEVER a `{not:}` on the nullable join.
tripLoads: {
  none: {
    removedAt: null,
    trip: { status: { in: ["Released", "InProgress", "AllDelivered", "Completed"] } },
  },
}
```

C-1: a `{not:}` on a nullable column drops NULLs (docs/DEFECT_LOG.md:24) — i.e. every
ordinary direct load, which has zero `TripLoad` rows, disappears from payroll entirely.
**Required test: a load with ZERO `TripLoad` rows is still collected.**

**(3) Cancelling a trip stamps `removedAt` on every `TripLoad` in the same transaction**
(§5.3, §7). Otherwise a trip cancelled mid-run strands its already-delivered loads: the
direct pool excludes them (active membership) and the trip pool excludes them (not
Completed), and the driver is silently never paid.

**(4) A Completed trip with an unconfirmed `TripCompensation` blocks its loads from the
direct pool AND surfaces on a "trips awaiting settlement" worklist.** Draining either way
silently is a double-pay window on one side and unpaid work on the other.

**(5) Excluding trip child loads from the EARNING pool must NOT exclude them from the
DEDUCTION pool.** COD recovery, claim chargebacks and the per-mile leg of every
`RecurringDeduction` derive from the ids of the `kind="load"` lines
(src/app/api/settlements/read-create.ts:128-130 → `assembleConfiguredAndProposalLines`;
src/lib/settlement-assembly.ts:118-121,313,369) — with trip children excluded that array
is empty, so per-mile deductions charge $0, the COD/claim loop never runs, and the
unreconciled-COD finalize gate blocks on nothing. Therefore
`assembleConfiguredAndProposalLines` and `buildCodPolicySnapshotForFinalize` receive the
**union of direct-load ids and active-`TripLoad` load ids** for the trips on the
statement, and the coverage set derives from that union, not from `kind === "load"`
lines.

## 12.2 Double-pay protection

The mechanism that actually exists, in order:

```text
1. Lock Settlement            SELECT ... FOR UPDATE   (src/app/api/settlements/route.ts:86)
2. Lock Driver                SELECT ... FOR UPDATE   (:116)
3. CLAIM every source atomically — conditional updateMany with a count-shortfall THROW.
   NO ROW LOCKS on Trips or Loads.
     a. trips:  updateMany({ where: { id: { in: tripIds }, orgId,
                                      settledOnSettlementId: null },
                             data: { settledOnSettlementId: id } })
     b. child loads of those trips: the SAME conditional claim (see §12.3)
     c. direct loads: the existing claim (route.ts:190-215)
   Count shortfall on any of the three → SettlementClaimRaceError → 409.
4. Previous-statement ledger lock inside prepareFinalizeLedger
   (src/lib/settlement-ledger.ts:50-80)
5. Plan-draw commit
```

**Global lock order is law: Settlement → Driver → Organization. No trip path may take a
Driver lock while holding a Trip lock.** *Rationale:* the draft's Driver→Settlement→Trip
order was the reverse of the live code and created an ABBA cycle against §7's
Trip→Driver edge; Postgres kills one side with 40P01, which today falls through to
`captureError` as a generic 500. Loads are deliberately never row-locked — the design
rationale is written at src/app/api/settlements/route.ts:200-207: a cross-driver race
shares neither lock, so only the conditional update can make the claim atomic.
**Add a 40P01 → 409 mapping to the settlements PATCH catch block regardless** — today
only `SettlementProposalError` and `SettlementClaimRaceError` map to 409
(route.ts:447-456).

## 12.3 The settled stamp claims BOTH grains

Settled-load immutability rests on **two** signals: `settledOnSettlementId != null` **OR**
any `kind="load"` `SettlementLine` referencing the load
(src/lib/load-settlement-guard.ts:51-61,94-97). A trip-settled load has **neither** — the
stamp is on `Trip` and the line's `loadId` is null by §6's invariant — so
`decideSettledLoadEdit` returns unblocked and the load can be reassigned to another driver
and collected again.

Requirements:

1. After stamping the trip, run the same conditional `updateMany` over its **active child
   loads** with a count-shortfall throw. Void releases both with the
   `settledOnSettlementId: id` filter, which leaves loads settled on a different
   statement alone (route.ts:275-282).
2. Extend `isLoadSettled` to `hasLoadSettlementLine || hasSettledTripMembership`.
   **Required call sites, named:** `src/lib/load-settlement-guard.ts`,
   `src/app/api/loads/route.ts:114`, `src/lib/p6/vehicle-writer.ts:64`,
   `src/lib/p6/split-order.ts:117` — the last two gate re-splitting a paid load on the
   `kind:"load"` count and would otherwise re-split trip-settled freight.
3. **Forbid `TripLoad` removal and `TripCompensation` edits once
   `Trip.settledOnSettlementId` is non-null**, server-side, with a test — otherwise
   removing a load from a settled trip flips the §12.1 exclusion and the load is
   collected again with a full claim count, so no error fires.
4. Call `isLoadSettled` in the **add-load-to-trip** path and refuse a load already
   carrying a settled stamp or an earning-kind line.

## 12.4 Statement presentation

**PR 0-B first.** In the settlement layer "Trip" already means one load:
`StatementTripRow`'s key is `loadId` (src/lib/statement.ts:267-268),
`const trips = input.loads.map(...)` (:398), and the coverage label renders "\<n\> of
\<n\> loads carry miles" (:574). The rename spans 14 files under src/, 18 repo-wide —
full list in PR 0-B (§14). Then:

* `buildStatementViewModel` takes a **new `tripRows` input** built from earning-kind lines
  carrying `tripId`.
* `contractPercent` becomes a **per-row pay-basis label** sourced from the
  `TripCompensation` snapshot, not a single driver-level `100 - marginPercent`.
* The **YTD gross collector extends to earning kinds** (src/lib/statement-read.ts:356
  collects only `kind="load"` loadIds today).

Statement input is `lines.filter(l => l.kind === "load" && l.loadId)`
(src/lib/statement-read.ts:136); left unchanged, a trip-only statement emails a PDF with
$0 gross, an empty load table, the wrong contract percentage and a real payout — and
`sendStatementEmail` fires automatically on the Draft→Finalized branch
(src/app/api/settlements/route.ts:425-429).

Presentation shape, corrected to the real run (census §3):

```text
TRIP T-2041 · 2026-02-13
8 loads · 3 brokers · 6 pickups · 5 deliveries

Trip gross           $2,506.25
Pay basis            28% of trip gross     (from the TripCompensation snapshot)
Driver earning       $701.75

Loads
L-1001 · ACV      L-1005 · Manheim
L-1002 · Manheim  L-1006 · Dealer
L-1003 · Dealer   L-1007 · ACV
L-1004 · ACV      L-1008 · Manheim
```

Direct-load lines are unchanged.

## 12.5 Void semantics — ruled, not left open

18 settlements have been voided in production (census §6); this path is exercised.

```text
Voiding a statement RELEASES Trip.settledOnSettlementId and the child-load stamps.
It LEAVES TripCompensation Confirmed and FROZEN.

Repricing requires an explicit TripCompensation void + re-confirm — a separate,
audited action that writes a new calculationSnapshot, stamps voidedAt on the
superseded TripCompensationLoad rows, and creates a new compensation row (which
the partial unique `TripCompensation_active_trip_key` permits precisely because
the old one is Voided).
```

Silently recomputing on void would make a void a way to reprice frozen payroll.

## 12.6 QBO

**The QBO mapper must change in the same PR as the kind extension (PR 0-A).**
`mapSettlementToBill` builds ONE positive aggregate line whose Amount is
`grossPay(lines)`, which filters `kind === "load"` (src/lib/qbo/bill-mapper.ts:71), then
loops the remainder pushing each as a **negative** amount, skipping only `kind === "load"`
or waived (:76) — so a `kind="trip"` line becomes a negative Bill line, and the
`mappedCents !== payout` guard (:96-104) cannot catch it because `payout` derives from
the same `computePayable` that mis-signs the line. Required in PR 0-A: the aggregate
positive line sums **all** earning kinds; the deduction loop skips **all** earning kinds;
a mapper unit test proves one load line ($1,000) + one trip line ($2,408) produce a
single positive Amount of 3408.00 with **no negative earning line**; and an independent
assertion proves **no earning-kind line is ever emitted with `Amount < 0`**. The QBO
Bill remains based on the finalized settlement total — trip support changes memo,
rendering and traceability, not the accounting path.

---

# 13. Code structure

`src/lib/trips` is **tiered**, and the tier is the contract — C-8 is the class where
`tsc` and `vitest` stay green while `npm run build` fails on "Can't resolve 'dns'", and
`migrate-deploy.mjs` has already applied the migration by then (package.json:7 runs it
before `next build`).

```text
src/lib/trips/
  ── ZERO-SERVER-IMPORT TIER ──────────────────────────────────────────
  may import: money.ts, date-utils.ts, load-money.ts, zod
  may NOT import anything transitively reaching db / with-org / qbo / pg
  contract.ts        wire + domain types
  types.ts
  vocabulary.ts      as const + z.enum (NOT validation.ts — pinned at 906)
  transitions.ts     status transition table
  readiness.ts       Ready rules (pure)
  capacity.ts        onboard timeline
  stop-order.ts      two-phase reorder plan
  economics.ts       gross, contribution — consumes operationalMoney
  compensation.ts    policy resolution + pay computation (pure)

  ── SERVER TIER ──────────────────────────────────────────────────────
  `import "server-only"` as LINE 1 (precedent: src/lib/mobile/load-assignment-server.ts:1)
  read.ts
  command-store.ts
  membership.ts
  movement.ts
  closeout.ts
  assignment.ts
```

Rules: cross-tier imports are `import type` **only**; **no barrel `index.ts` spans the
tiers**; only the pure tier is ever re-exported to Expo; `economics.ts` is permanently
pure-tier (`load-money.ts`'s own header states the rule verbatim,
src/lib/load-money.ts:1-19, and §11.2 requires it to consume `operationalMoney`); and
**`npm run build` passes is an explicit acceptance criterion on every PR** — no other
gate catches this class.

Settlement-side code:

```text
src/lib/settlement-trip.ts      NEW. All trip finalize/claim/release logic.
                                NOT src/app/api/settlements/route.ts (460 LOC
                                against MAX_LOC=600) and NOT settlement-assembly.ts
                                (537). Mirrors how settlement-ledger.ts and
                                settlement-assembly.ts were split out of the route.
```

Routes:

```text
src/app/api/trips/
  route.ts
  [id]/
    route.ts
    loads/route.ts
    stops/route.ts
    reorder/route.ts
    assignment/route.ts
    ready/route.ts
    release/route.ts
    cancel/route.ts
    complete/route.ts
```

Thin: `role gate → parse → call trip service inside withOrg → map domain result to HTTP`.

Hooks — and the cache-coherence rule that makes them safe:

```text
src/lib/hooks/
  trip-keys.ts            ONE exported invalidator, modelled on settlement-keys.ts
  use-trips.ts
  use-trip.ts
  use-trip-builder.ts
  use-fleet-assets.ts
  use-unplanned-freight.ts
```

`trip-keys.ts` fires `tripsKey`, `tripKey(id)`, `unplannedFreightKey`, `fleetAssetsKey`,
`["loads"]`, `["drivers"]` and the dispatch board's keys. **Every trip `useMutation` calls
it in `onSuccess`** (C-4; precedent src/lib/hooks/settlement-keys.ts:12-18, which
deliberately invalidates `["loads"]` and the deduction keys). *Rationale:* a stale cached
`loadsKey` payload (src/lib/hooks/use-loads.ts:103,179,355,399) shows a trip-assigned
load as unassigned on `/dispatch`, and the dispatcher dragging it onto another driver is
the operator action that triggers the ownership defect. A hook test asserts the exact
invalidation call list, the way `driver-compliance-invalidation.test.ts` does.

**No `useState(serverList)`** anywhere — least of all on the stop canvas and the
unplanned rail, where drag-and-drop makes the pattern highest-risk.

Components:

```text
src/components/trips/
  trip-command-board.tsx
  unplanned-freight-rail.tsx
  trip-card.tsx
  trip-builder.tsx
  trip-stop-canvas.tsx
  trip-detail-drawer.tsx
  trip-manifest.tsx
  trip-financial-summary.tsx
```

Each ≤ 600 LOC, antd-native, no new allowlist entries (§8.6).

---

# 14. Phased delivery plan

**Every gate below is a command or query with an expected result.** A gate that cannot
be run is not a gate.

## 14.0 The plan at a glance

| PR / Phase | Delivers | Blocked by | Blocks | Gate (summary — full command below) |
| --- | --- | --- | --- | --- |
| PR 0-A | `EARNING_KINDS` refactor (22 SettlementLine sites; a 23rd grep hit is an unrelated nav kind) + QBO mapper fix | — | Phase 11 | grep for `kind === "load"` sign tests → 0; `computePayable` trip test; mapper test |
| PR 0-B | `StatementTripRow → StatementLoadRow` rename (14 files in src/, 18 repo-wide) | — | Phase 11 | grep for old symbols in src/ → 0; tsc + unchanged statement snapshots |
| PR 0-C | Settlement seam split, zero behavior change | — | Phase 11 | check:loc clean; move-only diff review |
| PR 1 | `Truck`/`Trailer` models, `Driver`/`Vehicle` composite tenant keys, fleet vocabulary, 2 RLS test files | — | PR 1.2–1.4, PR 2.1 | disposable-PG migrate deploy + catalog queries + build |
| PR 1.2 | Thin fleet selector + inline create | PR 1; **O-1** (trailerType confirm) | PR 4.4 | UI create + cross-org invisibility |
| PR 1.3 | `Load.truckId`/`trailerId` composite FKs | PR 1 | — | pg_constraint shape; dispatch specs unchanged |
| PR 1.4 | PTI ↔ asset links + no-PTI Ready rule | PR 1 | §7 Ready PTI rule | truckId non-null on new rows; unit test |
| PR 2.1 | Trip spine schema (5 tables) + counter + reorder ruling + 2 RLS test files | PR 1 | everything trip-side | catalog queries; six-stop permutation test |
| PR 2.2 | Pure trip contracts (zero-server-import tier) | PR 2.1 | PR 2.3 | tests; build; zero-server-import grep |
| PR 2.3 | Trip services + load-owner lock on 2 existing hot paths | PR 2.2 | Phase 3 | concurrency refusal test; advisory-lock presence pin |
| Phase 3 | Read-only `/trips` workspace + APIs | PR 2.3 | Phase 4 | curl count; Playwright unchanged; burndown unchanged |
| Phase 4 (4.1–4.4) | Day-run builder (DnD, CAS, onboard count) | Phase 3 (P-1/P-2/P-3 gate specific outputs) | Phase 5 | builder e2e on the 2026-02-13 run; `?? 0` grep |
| Phase 5 (5.1–5.4) | Ready/release/cancel/complete lifecycle | Phase 4 | Phase 6 | at-most-once curl; shared-order, settled-load, workflow-guard tests |
| Phase 6 | Command board + **G-6 rollout measurement** | Phase 5 | Broad enablement decisions | four-decision Playwright spec; G-6 SQL after 4 weeks (O-2) |
| Phase 7/8 | Native Trip read + execution — **IMPLEMENTED/TESTED BEHIND PILOT** | P-4 blocks broad write graduation; P-5 closed; G-6 is rollout measurement | Broad native enablement | §9 contract tests; P-4 physical-device gate still required |
| Phase 9 | Rich multi-vehicle condition reports and generated packets — **DEFERRED**; exact movement evidence already implemented | O-3 (≥100 multi-vehicle loads or owner commitment) | — | existing multi-VIN execution tests + census SQL threshold for document expansion |
| Phase 10 | Closeout ships in PR 5.4; expenses **DEFERRED** | — (expenses: O-5) | — | — |
| Phase 11 | Trip compensation + settlement | PR 0-A + 0-B + 0-C, Phase 5 | Phase 12 pay fields | settlement-trip suites; check:loc |
| Phase 12 | Analytics and reporting | Phase 11; P-2 for mileage fields | — | non-null on the reference run |
| Phase 13.1 | Mapbox route intelligence | P-2, Phase 4 | — | exact source snapshot; fail-closed coordinates; pickup-before-delivery optimization; preview before canonical reorder |
| Phase 13.2 | Selectable what-if sandbox + available-Haulspan-load opportunity filling | Phase 13.1 | — | ephemeral candidates never persist; source fingerprint/CAS; exact baseline deltas; atomic Add receipt |
| Phase 13.3 | Proactive in-app watches + schedule/assignment assistance + usability telemetry | Phase 13.2 | Broad rollout measurement | tenant lease/idempotency/RLS tests; bounded paid-provider fan-out; typed currentness; privacy-minimized append-only events |

## Rules applying to every schema PR

1. **Never run `prisma migrate dev` with the ambient environment** —
   `prisma.config.ts:14-20` resolves the datasource to
   `MIGRATE_DATABASE_URL || DATABASE_URL`, which is **production**. Author and verify
   against a disposable Postgres with both variables overridden.
2. **Immediately before merge, re-check the migration folder timestamp against
   `origin/main`**, preferring a real generated `YYYYMMDDHHMMSS` on long-lived branches
   (`20260806010000` was issued twice concurrently; `customer_payer_alias` had to be
   renamed to `20260808222649` to restore monotonic deploy order — migration.sql:38-41).
3. Two NEW RLS test files per schema phase (invariant 12); no appends to
   `rls-behavior.test.ts` (449 LOC) or `rls-behavior-attention.test.ts` (557).
4. No GRANT in the migration. No trip table in `BOOTSTRAP_EXEMPT`.
5. `npm run build` passes — the only gate that catches C-8.

## Owner-data and service prerequisites

P-1 through P-5 are defined once, in §1.4, with what each blocks and why. Every
reference below (P-1 capacity, P-2 mileage, P-3 weight, P-4 device gate, P-5 Apple
enrollment) resolves there.

---

## Phase 0 — Census. COMPLETE.

Executed 2026-08-11 against live production as `neondb_owner` (`rolbypassrls = true`,
verified not assumed — an `rls_app` census would silently read as "clean fleet");
output is `docs/TRIP_OPS_PRODUCTION_CENSUS.md`.

**Numeric findings against the abort rule:**

```text
RUN GRAIN         487 of 539 driver-days carry 2+ loads (90 %)   → PASS: build the trip
PER-VEHICLE GRAIN  13 of 1,526 loads carry >1 vehicle (0.9 %)    → Defer rich packets; keep exact custody safety
NATIVE EXECUTION    4 LoadWorkflow rows, 3 devices               → Pilot only; P-4 gates broad graduation
EXPENSES            0 DriverExpense rows ever                    → FAIL: scope out
```

**Historical gate: SATISFIED.** Reproduce with the commands in census §9. Paper artifacts
still owed before PR 2.1: see O-4 (§1.4). The later owner-created `org_trip_pilot`
supersedes the census-era conclusion that a pilot organization was unnecessary.

---

## PR 0-A — `EARNING_KINDS` refactor. HARD BLOCKER ON PHASE 11. Schedulable now.

Touches no trip code. Land it independently of everything else.

* `export const EARNING_KINDS = new Set(["load", "trip"])` in `src/lib/settlement.ts`.
* Convert **every** `=== "load"` / `!== "load"` / `kind: "load"` sign test to set
  membership — **measured: 23 non-test call sites** (the gate's grep below); use 23 as
  the acceptance number. Known sites: `computePayable` (src/lib/settlement.ts:89),
  `grossPay` (:173), `totalWithheld` (:178), `src/lib/qbo/bill-mapper.ts:76`,
  `src/lib/mcp/cash-position.ts:83-84`, `src/lib/statement-read.ts:136/259/356/386`,
  `src/app/api/settlements/route.ts:108`, `src/lib/settlement-assembly.ts:119`,
  `src/components/settlement-preview.tsx:28`.
* DROP and re-ADD `SettlementLine_kind_check` (template:
  prisma/migrations/20260717000000_settlement_cod_claim_proposals/migration.sql:52-55).
* Update the comment at prisma/schema.prisma:1538.
* Fix `src/lib/qbo/bill-mapper.ts` per §12.6.

**Gate:**

```bash
npm test -- settlement-kinds      # the trip-sign suite:
                                  # computePayable([trip 240800, deduction 20000]) === 220800
                                  # bill mapper: ONE positive Amount 2408.00, no negative earning line

# The literal is NOT expected to reach zero. It has two distinct meanings and only
# one of them is a defect. Measured on the delivered branch: 12 non-test hits remain,
# every one of them legitimate.
grep -rn 'kind === "load"\|kind !== "load"\|kind: "load"' src/ | grep -v '\.test\.' | wc -l
                                  # expected: 12, classified as:
                                  #   7 LOAD IDENTITY ("is there a load line for THIS load") —
                                  #     loads/route.ts, settlements/route.ts, statement-read.ts x2,
                                  #     settlement-assembly.ts, p6/split-order.ts, p6/vehicle-writer.ts
                                  #   2 line CONSTRUCTION — settlement.ts, statement.ts
                                  #   2 COMMENTS — settlement-kinds.ts, settlement.ts
                                  #   1 UNRELATED — command-palette.tsx:274 is a navigation
                                  #     item kind, not a SettlementLine (the original
                                  #     "23 call sites" count included this false positive)

# The real gate: no SIGN decision may use the literal. Every one now asks isEarningKind.
grep -rn 'isEarningKind' src/ | grep -v '\.test\.' | grep -v 'settlement-kinds.ts' | wc -l
                                  # expected: >= 9 across settlement.ts, statement-read.ts,
                                  #   qbo/bill-mapper.ts, mcp/cash-position.ts, settlement-preview.tsx
```

---

## PR 0-B — `StatementTripRow` → `StatementLoadRow` rename. Schedulable now.

Mechanical, zero behavior change. The three symbols (`StatementTripRow`,
`tripGrossCents`, `tripsFooterTotals`) span **14 files under src/** — 7 non-test
(`src/lib/statement.ts` — the only file declaring `StatementTripRow` itself, at
:267,358,377,398 — `src/components/statement-document.tsx`,
`src/components/tma/settlement-view.tsx`, `src/lib/week-board-totals.ts`,
`src/lib/pdf/statement-pdf.tsx`, `src/lib/tma/core/statement-vm.ts`,
`src/lib/mobile/settlement-contract.ts`) plus 7 test files — and **18 repo-wide**,
adding `e2e/tma-ui-api.ts`, `apps/mobile/src/lib/schemas.ts`,
`apps/mobile/src/lib/settlements.test.ts` and
`apps/mobile/src/screens/settlement-detail-screen.tsx`.

**Gate:**

```bash
grep -rn 'StatementTripRow\|tripGrossCents\|tripsFooterTotals' src/ | wc -l   # expected: 0
npx tsc --noEmit && npm test -- statement                                     # unchanged snapshots
```

---

## PR 0-C — Settlement seam split. Prerequisite to Phase 11. Schedulable now.

Zero behavior change, existing tests green, landed and deployed on its own. Measured LOC
against `MAX_LOC = 600`: `src/app/api/settlements/route.ts` 460 (not allowlisted),
`src/lib/statement.ts` 594 (**six lines of headroom**), `src/lib/settlement-assembly.ts`
537 — and Phase 11 must add trip collection, claim/void logic and a statement trip
section to exactly those files. Without this split, a money-path refactor and a
money-path feature review each other in the same PR — what the adversarial-review rule
exists to prevent. Split along existing seams (finalize gates, ledger, statement rows)
and create `src/lib/settlement-trip.ts` as the empty, named home for Phase 11's logic.

**AS SHIPPED 2026-08-11.** Sections 1–5 of `statement.ts` (installment split, next draw,
recurring charge, payroll id, YTD totals) moved byte-identically into
`src/lib/statement-primitives.ts`, with `statement.ts` re-exporting the whole surface so
no caller changed. `statement.ts` 594 → **473**.

**`src/lib/settlement-trip.ts` was deliberately NOT created.** An empty module is dead
code, and §14 already commits PR 11.2/11.3 to putting all trip settlement logic in that
file — so it arrives at first point of use. **Phase 11's author should expect to CREATE
it, not find it.** (An earlier justification for skipping it claimed `knip` would flag the
empty module. `knip` is not installed in this repo; that claim was wrong. The real reason
is simply that it would be unreferenced code.)

**Carried risk, for Phase 11 review:** `settlement-assembly.ts` is at **537/600 — 63 lines
of headroom** — and PR 0-C did not split it, on the reasoning that Phase 11's new logic
lands in `settlement-trip.ts` leaving only wiring here. If that wiring exceeds 63 lines a
second seam split lands mid-feature, which is exactly the mixing PR 0-C exists to prevent.
Check this number before writing Phase 11 assembly code.

**Gate:**

```bash
npm run check:loc            # no new offender, no allowlist change
npm test -- settlement statement qbo
git diff --stat              # no behavioral hunks; reviewer confirms move-only
```

---

## Phase 1 — Fleet asset foundation

### PR 1 — `feat/trip-ops-pr1-fleet-assets`

Scope, exactly:

* Create `Truck` and `Trailer` with the **org relation only** — back-relations to
  not-yet-existing models fail `npx prisma validate`; each later PR adds its own
  back-relation with its forward field.
* Add `Driver_orgId_id_key` and `Vehicle_orgId_id_key` to the **existing** parents —
  index builds over a superset of the primary key, so they **cannot fail on live data**.
  They live here so PR 2.1 is new tables only.
* `src/lib/fleet-vocabulary.ts` (zero-server-import; `zod` only).
* `src/lib/fleet-vocabulary.test.ts` including the **lockstep gate** that reads the
  migration file and diffs each CHECK's literal set against the `as const` array.
* `src/lib/rls-ddl-fleet.test.ts` (catalog-only, `skipIf(!DATABASE_URL)`).
* `src/lib/rls-behavior-fleet.test.ts` (two-role, `skipIf(!DATABASE_URL || !RLS_APP_DATABASE_URL)`).

**No `/fleet` CRUD UI. No Load/PTI/Trip columns. Nothing references the new tables.**

**Gate — run every command; each has an expected result:**

```bash
docker run -d --name bc-pr1 -e POSTGRES_PASSWORD=postgres -p 5433:5432 postgres:18-alpine  # C-66: pin = prod major
export TESTDB=postgresql://postgres:postgres@localhost:5433/postgres
# pg_isready -h localhost -p 5433 → "accepting connections"

MIGRATE_DATABASE_URL=$TESTDB DATABASE_URL=$TESTDB npx prisma migrate deploy
# → "All migrations have been successfully applied." naming 20260811160000_fleet_assets_foundation

psql "$TESTDB" -c "SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, p.polname,
                          pg_get_expr(p.polqual, p.polrelid) AS qual
                   FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                   LEFT JOIN pg_policy p ON p.polrelid=c.oid
                   WHERE n.nspname='public' AND c.relname IN ('Truck','Trailer');"
# → exactly 2 rows; relrowsecurity=t AND relforcerowsecurity=t on both;
#   polname=tenant_isolation; qual = ("orgId" = current_setting('app.current_org'::text, true))

psql "$TESTDB" -c "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public'
  AND indexname IN ('Truck_orgId_id_key','Trailer_orgId_id_key','Driver_orgId_id_key',
                    'Vehicle_orgId_id_key','Truck_orgId_unitNumber_active_key',
                    'Truck_orgId_vin_active_key','Trailer_orgId_unitNumber_active_key',
                    'Trailer_orgId_vin_active_key') ORDER BY indexname;"
# → exactly 8 rows; the four *_orgId_id_key defs contain NO WHERE;
#   the four *_active_key defs each contain their WHERE predicate

npx prisma validate          # → "The schema at prisma/schema.prisma is valid."
npx prisma generate && npx tsc --noEmit       # → no output from tsc

DATABASE_URL=$TESTDB RLS_APP_DATABASE_URL=postgresql://rls_app:...@localhost:5433/postgres npm test
# → rls-coverage passes with NO edit (auto-enrolls both tables);
#   rls-ddl-fleet and rls-behavior-fleet both RUN — grep the reporter for "skipped"
#   on those three suites; a mis-gated skipIf reports GREEN while proving nothing

npm run lint && npm run check:loc
# → no eslint errors; no new offender. A check:loc failure on validation.ts means the
#   vocabulary went in the wrong module (pinned at 906, scripts/check-loc.mjs:101)

env -u MIGRATE_DATABASE_URL -u DATABASE_URL npm run build     # → next build completes

# BEFORE merge, against production, to size the two index builds:
psql "$MIGRATE_DATABASE_URL" -c 'SELECT (SELECT count(*) FROM "Driver") AS drivers,
                                        (SELECT count(*) FROM "Vehicle") AS vehicles;'
# → census says 19 and 1,549. If Vehicle ever exceeds ~100k, split those two indexes
#   into their own CONCURRENTLY migration outside the BEGIN/COMMIT.

git fetch origin && diff <(git ls-tree origin/main --name-only prisma/migrations/ | sort) \
                        <(ls prisma/migrations | sed 's|^|prisma/migrations/|' | sort)
# → the ONLY difference is this PR's folder, sorting strictly after 20260808222649

# AFTER deploy, against the production Neon branch:
psql "$MIGRATE_DATABASE_URL" -c "SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relname IN ('Truck','Trailer');"
# → 2 rows, t/t on both. Green CI is not proof of prod RLS: assert-rls-role.mjs
#   inspects only the connecting role.
```

**Known risks, carried:** the two indexes on existing tables build inside BEGIN/COMMIT and
hold a SHARE lock; they cannot fail but could stall writes on a large table (mitigated by
the pre-merge row count). The `trailerType` vocabulary is a NEW closed set with no legacy
data to validate against — **O-1**: surface it to the owner before PR 1.2 builds a form
around it; widening it later is a DROP-and-re-ADD of the CHECK plus the `as const` array,
which must go through a migration.

### PR 1.2 — Thin fleet selector

Search + inline create on the trip assignment panel. Four fields, `requireRole` on the
server, **not** a `/fleet` workspace (census §4: 4 truck numbers, 0 trailers).
**Gate:** create one truck and one trailer through the UI; `SELECT count(*)` returns 1
for each under the owner role; both invisible to a second org through `rls_app`
(covered by the PR 1 behavior test).

### PR 1.3 — `Load.truckId` / `Load.trailerId`

Direct-load equipment assignment, composite FKs. **Do not fabricate trailer assets**;
"suggest from legacy Driver fields" is not presented as a feature (census §4).
**Gate:** `psql -c "SELECT conname, confdeltype FROM pg_constraint WHERE conrelid =
'public.\"Load\"'::regclass AND conname LIKE '%truck%' OR conname LIKE '%trailer%';"`
returns two composite FKs with `confdeltype='r'`; existing dispatch Playwright specs
pass unchanged on the same commit.

### PR 1.4 — PTI ↔ asset links

`PtiInspection.truckId` / `trailerId` / `tripId` + frozen label snapshots. No backfill
(`PtiInspection` = 0 rows, census §4); ship the forward rule and its test — an Open
`OutOfService` `PtiDefect` whose inspection has no `truckId` blocks Ready.
**Gate:** `SELECT count(*) FROM "PtiInspection" WHERE "truckId" IS NULL;` returns 0 for
rows created after this PR; the no-PTI-record Ready unit test passes.

---

## Phase 2 — Trip spine

### PR 2.1 — Schema

Tables: `Trip`, `TripLoad`, `TripStop`, `VehicleMovement`, `TripCommand`, plus the
AppConfig trip counter. Includes every composite FK shape from §5.5, every partial unique
from §5.1/§5.3/§5.5, every named CHECK, `src/lib/trips/vocabulary.ts`, the FORCE RLS trio
per table, and two NEW RLS test files (`rls-ddl-trips.test.ts`,
`rls-behavior-trips.test.ts`).

**Settled here, not later:** the TripStop sequence ruling (§5.4) and the trip-number
counter (§5.2).

**Gate:**

```bash
# RLS DDL across all five tables
psql "$TESTDB" -c "SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, p.polname
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  LEFT JOIN pg_policy p ON p.polrelid=c.oid WHERE n.nspname='public'
  AND c.relname IN ('Trip','TripLoad','TripStop','VehicleMovement','TripCommand');"
# → 5 rows, t/t, exactly one tenant_isolation policy each

# Composite FKs are real, not single-column
psql "$TESTDB" -c "SELECT conname, array_length(conkey,1) AS cols FROM pg_constraint
  WHERE conrelid='public.\"VehicleMovement\"'::regclass AND contype='f' ORDER BY conname;"
# → pickup/delivery stop FKs have 3 columns; tripLoad FK has 3; vehicle FK has 2

# Partial uniques exist and are partial
psql "$TESTDB" -c "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public'
  AND indexname IN ('TripLoad_active_load_key','VehicleMovement_active_vehicle_key');"
# → 2 rows, each indexdef contains WHERE ("removedAt" IS NULL)

# The reorder that would have shipped broken
npm test -- trip-stop-reorder   # real-Postgres test permuting six stops in ONE transaction
```

### PR 2.2 — Pure contracts

`transitions.ts`, `readiness.ts`, `capacity.ts`, `stop-order.ts`, `contract.ts`,
`types.ts`. Zero-server-import tier.

**Gate:** `npm test -- trips/` passes; `npm run build` passes; a grep proves no pure-tier
file imports `@/lib/db`:
`grep -rln 'from "@/lib/db"\|with-org\|"pg"' src/lib/trips/{contract,types,transitions,readiness,capacity,stop-order,economics,compensation,vocabulary}.ts | wc -l` → 0.

### PR 2.3 — Services, including two EXISTING routes

Create trip, add/remove load, assign resources, reorder stops, cancel planning trip.

**Explicitly modifies existing hot paths:** `PUT /api/loads` and `src/lib/loads/create.ts`
gain `takeAdvisoryXactLock(tx, \`${orgId}:load-owner:${loadId}\`)` as their first statement
inside `withOrg`, ownership re-read inside the lock (invariant 1; both files measured at
zero `FOR UPDATE` and zero advisory-lock calls today). Not deferrable to Phase 5 —
without it, an interleaved direct assignment and trip membership both commit and the
load has two execution owners with no error anywhere. Every new write file is added to
`src/lib/advisory-lock.test.ts`'s presence list in this PR.

**Gate:**

```bash
npm test -- trip-membership.concurrency
# real-Postgres, two interleaved transactions: the second is REFUSED with 409,
# not both committing

npm test -- advisory-lock        # presence pin includes every new trip write file
psql "$TESTDB" -c 'SELECT count(*) FROM "Trip";'   # after the concurrency test: exactly 1
```

---

## Phase 3 — Read-only trip workspace

`GET /api/trips`, `GET /api/trips/[id]`, `/trips` route, list + filters + detail drawer,
unplanned-freight query with eligibility reasons.

**Gate (falsifiable, replacing "see active and planning trips"):**

```bash
# seed three trips through the Phase 2 API, then:
curl -s "$APP/api/trips?status=Planning" | jq 'length'        # → 3
# each appears on /trips with correct status, driver and date filters
npx playwright test dispatch                                   # existing specs pass UNCHANGED
npm test -- antd-migration-guard                               # burndown count unchanged
```

---

## Phase 4 — Day-run builder

* **PR 4.1** Create trip from a driver + `pickupDate` selection; generate stops; create
  `VehicleMovement` rows; exact-address stop reuse.
* **PR 4.2** Drag-and-drop reorder over the **two-phase rewrite** settled in PR 2.1;
  one-statement CAS on `expectedVersion`; pickup-before-delivery enforcement plus the
  post-mutation assertion (invariants 5, 6).
* **PR 4.3** Onboard **count** after each stop only — deadhead, utilization and weight
  are **blocked on P-1/P-2/P-3** and not in this PR.
* **PR 4.4** Driver/truck/trailer assignment, availability and conflict checks,
  readiness panel. The availability check takes Driver **first** or uses a
  conditional-update claim — never a Driver lock under a Trip lock (invariant 16).

**Gate:**

```bash
# Build the real run, not a fixture: the 2026-02-13 driver-day
# (8 loads, 3 brokers, 6 origins, 5 destinations — census §3)
npm test -- trip-builder.e2e
# → 8 loads join one trip, 11 stops generated, reorder permutes without 23505,
#   onboard count returns to 0 after the last stop

grep -rn '?? 0\|| 0' src/lib/trips/economics.ts src/lib/trips/capacity.ts   # → 0 matches
```

---

## Phase 5 — Release and lifecycle

* **PR 5.1** Ready transition + full readiness validator (settled-load ban, PTI-empty
  rule, P-1-gated capacity rule).
* **PR 5.2** Idempotent release; plan snapshot; **canonical-path driver projection**
  (§3.2) with whole-release refusal; one notification. Enforces invariant 8 at its named
  site, `src/lib/mobile/workflow-server.ts:249-257`, with the mirrored refusals.
* **PR 5.3** Cancel (stamping every `TripLoad.removedAt`) and amend; versioned amendment
  notifications.
* **PR 5.4** `AllDelivered` derivation; office-controlled Complete; closeout blockers
  and overrides.

**Gate:**

```bash
# at-most-once, server-side (device observation is separate — P-4/P-5 unmet)
curl -X POST "$APP/api/trips/$T/release" -H 'x-request-id: r1' -d @release.json   # 200
curl -X POST "$APP/api/trips/$T/release" -H 'x-request-id: r1' -d @release.json   # 200 replay
psql -c "SELECT count(*) FROM \"TripCommand\" WHERE \"tripId\"='$T' AND command='release';"  # → 1
psql -c "SELECT \"releasedAt\" FROM \"Trip\" WHERE id='$T';"   # → unchanged between the two calls
# notification at-most-once is asserted at the send-site with a spy in the unit test;
# the device observation is separate and blocked on P-4/P-5

npm test -- trip-release.shared-order    # release over a SHARED-Order load succeeds,
                                         # does not raise the p6 canonical-writer error
npm test -- trip-release.settled-load    # release REFUSED (409) when any child load is settled
npm test -- workflow-server.trip-guard   # released trip's child load cannot acquire a LoadWorkflow
```

---

## Phase 6 — Command board, then the kill gate

Active trip cards, stop timelines, status lanes, exceptions, dashboard trip KPIs, hybrid
Direct/Trip filters. Mapbox routing and the planning-intelligence surfaces ship in
Phase 13 behind the same pilot controls.
**Gate:** a Playwright spec performs all four board-level decisions without opening a
detail page — release a Ready trip, reassign a driver, spot an exception, see gross vs
estimated pay.

### G-6 — the kill gate. Falsifiable, with an abort rule.

After **four weeks of real dispatcher use**, run against production:

```sql
-- median loads per trip
SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY n) AS median_loads_per_trip
FROM (SELECT "tripId", count(*) AS n FROM "TripLoad"
      WHERE "removedAt" IS NULL GROUP BY "tripId") t;

-- adoption: share of multi-load driver-days that actually became trips
SELECT count(*) FILTER (WHERE has_trip) * 1.0 / count(*) AS adoption
FROM ( ... driver-day roll-up joined to TripLoad ... ) d;
```

```text
ABORT IF median loads per trip < 3, OR adoption < 0.5, OR the dispatcher has
reverted to the week board. On abort: flag off, stop new trip creation, keep the
history, and re-plan broad rollout. Implemented Trip capabilities remain behind
pilot controls for validation; this measurement does not authorize broad enablement.
```

The rationale is C-16: a gate built against an imagined format while nothing measures the
real one (docs/DEFECT_LOG.md:440-474). The census made the *pre*-build measurement; G-6
makes the post-build one.

---

## Phase 7 / 8 — Native Trip read and execution. IMPLEMENTED/TESTED BEHIND PILOT.

The historical census remains: 4 `LoadWorkflow` rows, 22 commands, 3 `MobileDevice`
rows, 0 `MobileFinanceCommand`, and 0 `CodCollection` (census §5). The owner authorized
implementation behind pilot controls. The §9 read and execution scope is implemented
and covered by offline behavioral, custody, tenancy, receipt, deep-link, and release-pin
tests. **P-4 remains unpassed and blocks broad write graduation. P-5 is closed. G-6
measures whether to broaden rollout; it does not block the implemented pilot path.**

---

## Phase 9 — Multi-vehicle evidence and documents. DEFERRED.

Reason, measured: 13 of 1,526 loads carry >1 vehicle (0.9 %); `LoadInspection` has 4
rows, all carrying a `vehicleId` (census §2, §5). **Unblocks when (G-9 / O-3):**
`SELECT count(*) FROM (SELECT "assignedLoadId" FROM "Vehicle" WHERE "voidedAt" IS NULL
GROUP BY 1 HAVING count(*) > 1) x;` **≥ 100** — or the owner commits to car-haul
equipment. Scope when it unblocks: §10, including the `LoadInspection`
composite-key prerequisite.

---

## Phase 10 — Trip expenses and closeout. DEFERRED (expenses) / partial (closeout).

Reason, measured: `DriverExpense` = **0 rows ever** (census §5). Closeout ships now, in
PR 5.4: actual mileage, COD closeout summary, missing-document worklist, manual
completion with restricted override. Deferred: every expense surface,
reimbursement-versus-company classification, and the expense component of trip
contribution (§11.3, §11.4, O-5). Trip exceptions **fork** from the Needs Attention
queue (Appendix A.2) — no `ATTENTION_KINDS` change, no `na-policy` version bump.

---

## Phase 11 — Trip compensation and settlement

**BLOCKED ON PR 0-A, PR 0-B AND PR 0-C. Phase 11 cannot ship without the `EARNING_KINDS`
refactor over 23 call sites and the `StatementTripRow` → `StatementLoadRow` rename over
14 files in src/ (18 repo-wide, including apps/mobile and e2e).** No part of this phase
may be attempted first.

* **PR 11.1** `DriverCompensationPolicy`, `TripCompensation`, `TripCompensationLoad`;
  the single exported resolver; policy snapshot; preview engine. Throw-a-409 on an
  unresolvable non-`Manual` policy.
* **PR 11.2 + PR 11.3 land as ONE PR.** Migrations apply inside `npm run build`, so the
  money collection landing one merge ahead of its double-pay guard would be live and
  payable with no `settledOnSettlementId` populated by anyone. The combined PR contains:
  `SettlementLine.tripId`; `kind="trip"`; the trip pool with its `completedAt` predicate;
  the positive-form direct-pool exclusion; the **both-grain claim** (§12.3); void
  release; the trip-aware `isLoadSettled` and its four named call sites; the
  40P01 → 409 mapping; the deduction-pool union (§12.1 item 5). All of it in
  `src/lib/settlement-trip.ts`.
* **PR 11.4** Statement web/PDF/mobile presentation over the renamed types; `tripRows`
  input; per-row pay-basis label; YTD gross over earning kinds; QBO Bill memo/reference;
  email delivery.

`trips.driverPayEnabled` stays **false in production** until 11.1 + the combined
11.2/11.3 have landed, and the flag is read **server-side in assembly**, not merely hidden
in the UI (C-2).

**Gate:**

```bash
npm test -- settlement-trip
# finalize one statement with one trip earning and one direct-load earning;
# then prove: neither can be collected again; the trip's child loads carry
# settledOnSettlementId; a load with ZERO TripLoad rows is still collected;
# a trip completed outside the window is NOT collected

npm test -- settlement-trip.void
# void → Trip.settledOnSettlementId and child stamps released;
# TripCompensation stays Confirmed and frozen;
# re-draft pays the frozen amount until an explicit comp void + re-confirm

npm test -- settlement-trip.deductions
# a trip statement with one COD load and one claim load produces exactly one
# cod-collected line and one claim line, and 409s with `unreconciledCod`
# until the cash is recorded

npm test -- settlement-trip.concurrency
# same load cannot fund two trip compensations;
# two settlements attempting the same trip → exactly one wins, other gets 409

npm run check:loc     # PR 0-C made the room; this must still pass
```

---

## Phase 12 — Analytics and reporting

Trip gross, trip contribution, gross per load/vehicle, stop dwell time, on-time
pickup/delivery, trips awaiting close/settlement, revenue/margin by truck and trailer.
The live Trip workspace now computes deadhead, empty-slot miles, capacity-mile utilization,
road miles, drive time, gross per mile, and projected contribution per mile from its
Mapbox route plan. Report-field registry additions remain separate work: trip number,
trip status, truck, trailer, stops, loads, vehicles, trip miles, trip pay, trip
contribution.
**Gate:** each new report field returns a non-null value for the 2026-02-13 run, or is
absent from the registry — a field that renders "—" for every row is not shipped.

---

## Phase 13 — Planning intelligence

### Phase 13.1 — Mapbox route intelligence (scoped 2026-08-22)

The current Trip gets an interactive road map, per-leg loaded/empty/unknown state,
road miles, drive time, deadhead, empty slot-mile exposure, capacity-mile utilization,
gross per mile, and projected contribution per mile. Planning Trips may request a faster
stop order. The server obtains a Mapbox duration matrix, runs a deterministic
pickup-before-delivery heuristic with the first and final points fixed, reroutes the
proposal, and returns a comparison. It never writes during preview; the dispatcher must
choose **Apply**, which then uses the canonical versioned reorder mutation and its
server-side invariants.

**Gate:** exact tenant/version snapshot; optimization is limited to 25 route
coordinates, while Directions supports at most 250 points, chunks without dropping
legs, runs no more than two provider calls concurrently, and shares a 30-second route
deadline plus request cancellation across the worker pool. A failed chunk aborts its
peer and starts no later chunk; a pre-aborted request cannot become a zero-mile plan.
TanStack query cancellation and optimization-preview teardown propagate the browser
abort through Next to that same provider signal. Switching Trip identity or version
also cancels the obsolete preview. Matrix and Directions share one
30-second optimization deadline. The org and actor budgets are charged by the maximum
paid Directions/Matrix calls one request can make. Deterministic provider/configuration
failures are not retried. Missing
coordinates fail visibly; all pickup-before-delivery constraints survive; current order
wins unless the proposal is faster; stale previews cannot commit and force an
authoritative Trip refetch; route actions use the shared owner/admin/dispatcher planning
grant that mirrors the server's owner bypass; server and browser Sentry spans strip Mapbox paths/queries
and Mapbox HTTP breadcrumbs are dropped so credentials and coordinates cannot escape;
route geometry is not persisted; the production pilot renders the real map and a safe
preview.

### Phase 13.2 / 13.3 — implemented behind the Trip pilot

The selectable what-if workspace accepts an explicit subset of same-organization booked
loads plus bounded speculative candidates. Speculative candidate values are temporary
Mapbox Search Box input and are never durable Haulspan freight. The server returns a
source-revision fingerprint, capacity truth, exact confirmed-money coverage, a bounded
Mapbox route, and baseline-versus-scenario economics before any commit. Missing
coordinates, capacity, or confirmed money remain `null` with a typed reason—never zero.
Create re-locks and re-reads the selected booked loads and requires the exact reviewed
fingerprint; it cannot persist speculative candidates.

Opportunity filling reads only eligible, unowned, unsettled Haulspan loads, applies the
tenant-safe predicates before the 200-row cutoff, deterministically test-fits capacity,
and pays Mapbox to compare at most five candidates. **Add** is an explicit dispatcher
action: the shared service re-proves source freshness, custody, settlement, capacity,
and shortlist membership, then writes membership, stops, movements, command, audit, and
the alert transition in one transaction. It does not buy external freight, contact a
marketplace, or auto-book a load.

Each Planning Trip may also hold one proactive in-app watch. The production Inbox tick
admits the ten oldest-due watches per tenant, runs at most five concurrently inside a
90-second two-wave envelope, and still consumes the durable organization and system-actor
Mapbox budgets. `nextRunAt` is exposed as **Due after**, not a guaranteed wall-clock
execution time. Active alerts carry a closed currentness/review contract; changed Trip,
watch, money, appointment, source, or load facts expire the active snapshot and release
its unique slot. Viewed and dismissed alerts remain historical; only a current,
unexpired alert can be added.

Late-stop risk and assignment recommendations are deterministic projections over
current Trip/resource/route facts and remain preview-only. Adoption/usability events are
append-only and server-attributed, with a closed event/result vocabulary and no free
text, addresses, coordinates, customer/driver names, VINs, or money. No OpenRouter model
sits on these money, custody, routing, or acceptance boundaries. No optimizer releases,
books, or mutates a Trip by itself; deterministic services validate and the dispatcher
confirms every effect.

---

# 15. Test matrix

## 15.1 Unit

* Trip transition table
* Effective assignment resolution (driver, truck, trailer)
* Pickup-before-delivery, including the cross-trip case the composite FK prevents
* Stop reorder plan (two-phase output)
* Capacity timeline and onboard count returning to zero
* Trip gross — including **throws** on a missing `LoadCompensation`, never `?? 0`
* Compensation bases, including the shape CHECK's application-level twin
* `percentBps` ↔ `marginPercent` converter polarity
* `computePayable([trip 240800, deduction 20000]) === 220800`
* QBO mapper: one load line + one trip line → single positive `3408.00`, no negative
  earning line
* Completion blockers
* Direct/trip settlement exclusion, **including a load with ZERO `TripLoad` rows**
* Trip expense aggregation on a row carrying both `tripId` and `loadId` (union by id)
* `payloadHash` canonical subset: drifted GPS + later timestamp replays; different
  `movementId` collides
* Vocabulary lockstep: each migration CHECK's literal set deep-equals its `as const` array

## 15.2 Database (real Postgres)

* `rls-coverage` auto-enrolls every new table with no edit
* NEW `rls-ddl-*.test.ts` and `rls-behavior-*.test.ts` per phase, asserting exactly what
  invariant 12's artifact table specifies — plus, in behavior: UPDATE of another org's
  row reports `rowCount 0`
* Cross-tenant trip/load assignment fails at the FK, not the app layer
* One active trip per load
* Unique trip number allocation under concurrency
* Same vehicle cannot appear twice **actively** in a trip; a removed movement does not
  block a re-add
* Soft-removed `TripLoad` does not block valid reassignment, and the re-add does **not**
  destroy `removedByUserId` / `removedAt` / `removalReason`
* **Six-stop permutation in one transaction** (the reorder that would have 23505'd)
* Two overlapping `TripCompensation` rows: the second is allowed only when the first is
  `Voided`
* A trip release over a **shared Order** load succeeds instead of raising the p6
  canonical-writer error

## 15.3 Concurrency

* Two dispatchers add the same load to different trips → one 409
* **Direct assignment races trip assignment → the second is REFUSED with 409, not both
  committing** (this asserts the refusal, not merely that both paths exist)
* Stop reorder races another reorder → one 409-stale via the CAS
* Release races load removal
* Driver command races trip amendment
* Complete races final vehicle delivery
* Two settlements attempt the same trip → exactly one wins
* **The same load funds two trip compensations → refused**
* Settlement void races a new settlement draft
* No 40P01 is observable on any settlement path under the stated lock order; if one
  occurs, it maps to 409

## 15.4 Web E2E — over the real run

```text
Select driver + 2026-02-13
→ builder proposes 8 loads across 3 brokers
→ verify 6 pickup and 5 delivery stops
→ assign driver / truck / trailer
→ reorder
→ release
→ amend
→ all delivered
→ complete
```

## 15.5 Financial E2E

```text
Trip completed
→ compensation confirmed (TripCompensationLoad rows written in the same tx)
→ settlement drafted (trip pool windowed by completedAt)
→ finalized (trip AND child loads stamped)
→ PDF generated with a per-row pay basis and non-zero YTD gross
→ QBO Bill pushed with ONE positive aggregate line
→ settlement voided (both stamps released, compensation still Confirmed)
→ a child load's gross is corrected
→ re-draft STILL pays the frozen amount until the compensation is explicitly
  voided and re-confirmed
→ trip becomes eligible exactly once again
```

## 15.6 Mobile E2E — implemented in automation; physical gate still open

Automated contracts cover download → offline queue → acknowledge/start/stop/movement
execution → scoped evidence/COD → reconnect/replay → exact server receipt, including
cached-data-on-error behavior. The signed physical-iPhone gate now has separate mandatory
Direct Load and Trip lanes; the Trip lane adds real APNs deep links, airplane-mode/process-
kill/reconnect execution, multi-VIN final-delivery COD, and stale-plan review. P-4 remains
open and is not represented as passed by these tests.

---

# 16. Migration and rollout

## 16.1 Additive only

* No removal of existing Driver equipment fields
* No conversion of existing loads into trips
* No change to the current Direct Load workflow
* No global default switch

## 16.2 Feature configuration — new work, not existing infrastructure

**`OrgConfig` contains exactly one row in all of production**
(`org_default / onboarding_dismissed / 1`, census §7); it has never been used as a
feature-flag store and no general org feature-flag registry exists. The read path,
caching, and **default-when-absent** semantics for these flags are new work to specify
and test:

```text
trips.enabled
fleetAssets.enabled
trips.defaultOperationsView
trips.capacityOverrideRoles
trips.requirePtiForRelease
trips.driverPayEnabled
```

Mechanism: `OrgConfig` with `isSecret: false`, plus `GET /api/settings/trips` +
`PATCH` (`requireOrgSession` read, `requireRole(['owner','admin'])` write), a
`useTripSettings()` hook with `tripSettingsKey`, and a **parse-fail-closed** helper
mirroring `parseOrgCodPolicy`.

**Server-side enforcement is mandatory (C-2).** `trips.enabled` is checked in the route
handlers, not by hiding a nav item. `capacityOverrideRoles` is enforced by `requireRole` on
the server. `trips.driverPayEnabled` is read **inside settlement assembly**.

## 16.3 Deployment order — one automatic step, plus one manual measurement

```text
Vercel build (package.json:7):
  prisma generate → scripts/migrate-deploy.mjs → scripts/assert-rls-role.mjs → next build
```

A bad trip migration therefore **fails the deploy** and the previous deployment stays
live. The migration must add **no GRANT** and must coexist with the payer-alias seed
already in `migrate-deploy.mjs`.

**Then, manually, after every schema deploy:** measure `pg_class.relrowsecurity`,
`relforcerowsecurity` and `pg_policies.qual` for the new tables on the production Neon
branch — `assert-rls-role.mjs` inspects only the connecting role
(scripts/assert-rls-role.mjs:16-52), so **green CI is not proof of production RLS**.

Rollout sequence:

```text
1. Build-time migration + RLS role gate (automatic)
2. Post-deploy live-Neon RLS measurement (manual, required)
3. Dark backend services
4. Read-only APIs
5. Internal UI behind trips.enabled = false
6. Enable for isolated `org_trip_pilot` only; keep `org_default` unchanged
7. Driver read-only experience   (implemented/tested behind pilot)
8. Driver execution              (implemented/tested behind pilot; P-4 blocks broad graduation)
9. Financial closeout            (blocked: PR 0-A, 0-B, 0-C)
```

The historical census predated the owner-created isolated pilot. Rollout now targets
`org_trip_pilot` first and explicitly excludes `org_default`/JKX from Trip enablement and
seed writes. The stage ladder is: synthetic local data → isolated pilot data → dispatcher
plans → production pilot smoke → G-6 → any broader enablement decision.

## 16.4 Rollback

Because all changes are additive:

* Disable `trips.enabled`
* Stop new trip creation
* Preserve existing trip history
* Return active work to direct dispatch through a **governed conversion command** — which
  must stamp `TripLoad.removedAt` (§5.3) so the loads re-enter the direct settlement pool
* Never delete trip records during rollback

---

# 17. Deferred from the initial production release

Not in the first production scope:

* Three-dimensional deck geometry, deck position, axle-weight optimization *(0.9 % of
  loads carry >1 vehicle — census §2)*
* Automatic trip release; autonomous load booking
* Fuel-card imports; ELD integrations; OEM/auction EDI
* Real-time public tracking links *(Trip map display itself ships in Phase 13.1)*
* **Mid-trip driver/equipment reassignment inside one Trip record.** RULING: a mid-route
  breakdown is handled by **removing the affected `TripLoad`s and re-dispatching those
  loads DIRECT** — the path is in the §15 test matrix and the Phase 5 smoke. The
  successor-trip alternative is structurally unrepresentable (invariant 4), and 95 % of
  loads deliver same-day (census §3), so re-dispatch covers the rare case.
* `Transferred` as a movement state (follows from the above)
* Automated backhaul purchasing or external-marketplace booking *(matching available
  Haulspan loads and in-app alerts ship in Phase 13.2/13.3)*
* AI-selected financial amounts; AI-selected VIN or customer identity
* Trip expenses, reimbursements and chargebacks *(0 `DriverExpense` rows ever — census §5)*
* Multi-vehicle condition reports and multi-unit BOL *(deferred to gate G-9, §14)*
* Week-spanning statements and multi-day offline windows *(95 % same-day — census §3)*
* Load splitting under an Order as part of any trip flow *(0 splits in 1,526 orders —
  census §2)*
* `/fleet` CRUD workspace *(4 truck numbers, 0 trailers — census §4)*
* Extending `ATTENTION_KINDS` for trip exceptions *(signed-policy version bump,
  Appendix A.2)*

## Separately logged, not trip work

**24 loads have `deliveryDate` before `pickupDate`** (census §3). A pre-existing
data-quality defect, unrelated to trips, owed its own cleanup. Trip sequencing must not
inherit it: the day-run builder groups on `pickupDate` only, and the `AllDelivered`
derivation reads movement state rather than date ordering.

---

# 18. Definition of production-ready

Trip Operations is production-ready when **the run that already happened** works
end-to-end.

> **The reference run — 2026-02-13, driver `cmr18ibz10001…`: 8 loads, 3 brokers, 6
> distinct origins, 5 distinct destinations, $2,506.25 gross, all picked up and delivered
> the same day** (census §3).

This replaces the draft's eight-vehicle nine-car-trailer scenario, which this business
has never run (census §2, §4). The reference run is a real row, so every gate below is
exercisable against production data rather than a fixture — the whole point of C-16.

The system must support:

1. Grouping a driver's same-day loads into one ordered multi-stop run.
2. Ordered multi-stop planning across 6 origins and 5 destinations.
3. Reordering stops without a unique-index collision (two-phase rewrite).
4. Onboard count after every stop, returning to zero at the end.
5. Capacity after every stop — **only once P-1 supplies `nominalVehicleCapacity`**.
6. Optional yard/current-location anchors.
7. Driver, truck and trailer assignment with no Driver-lock-under-Trip-lock ordering.
8. Idempotent release: the same requestId twice produces one command row and one
   notification.
9. A release that refuses wholesale — with a 409 listing blockers — when any child load
   is settled, has a started direct workflow, or fails the canonical assignment path.
10. Automatic `AllDelivered`; office-controlled `Completed`.
11. Separate broker invoices across 3 brokers on one run — no `Trip.invoiceStatus`.
12. **One** trip-based driver earning that **adds** rather than subtracts.
13. A statement PDF showing the trip's real gross, its per-row pay basis, and a YTD gross
    that includes it.
14. A QBO Bill with one positive aggregate line covering all earning kinds.
15. Settlement and QBO traceability from the line back to the trip and its loads.
16. **No duplicate load/trip driver payment** — proven by the both-grain stamp, not by a
    live join.
17. Void → release both grains → re-draft pays the frozen amount until an explicit
    compensation void and re-confirm.
18. COD, claim and per-mile deductions still assembled for a trip statement.
19. No cross-tenant data access — proven by `relrowsecurity` + `relforcerowsecurity` +
    the exact policy `qual` measured on the **production** Neon branch, plus a two-role
    behavior test, not by `rls-coverage` alone.
20. Existing hotshot workflows and the existing dispatch views passing unchanged on the
    same commit.

## First implementation sequence

The sequence is stated once, at the front: §1.3. The ordering rules there
(builder after PR 3.x is live-verified; Phase 11 after PR 0-A/0-B/0-C; native
implemented/tested behind pilot with P-4 still required for broad write graduation) are
part of this definition of production-ready. G-6 remains a rollout measurement and P-5
is closed; neither is an implementation veto.

---

# Appendix A — v0 → v1 change record

Draft v0 was written before anything was measured; the census and the repository
baseline contradicted it in load-bearing places. This appendix is the audit trail; the
body of the plan is the result.

## A.1 The change table

| # | Draft v0 asserted | Measurement | Change in v1 |
| --- | --- | --- | --- |
| 1 | Trip Operations is justified by multi-vehicle loads (one load, 8 cars, 6 stops) | **13 of 1,526 loads carry >1 vehicle (0.9 %)**; **487 of 539 driver-days carry 2+ loads (90 %)** (census §1, §3) | Thesis re-anchored on **multi-load, single-day, multi-stop driver runs**. §1, §2, §3, §18 rewritten |
| 2 | §18 done = 8 vehicles, 4 loads, 3 brokers, 6 stops, one nine-car trailer | The largest real run is **2026-02-13: 8 loads, 3 brokers, 6 origins, 5 destinations, $2,506.25** (census §3) | §18 rewritten to that run. It already happened, so the DoD is exercisable on a real row instead of a fixture |
| 3 | "When only some vehicles from a load move on another trip, split the load under the Order first" | **0 order splits. 1,526 orders, 1,526 loads, all 1:1** (census §2) | Kept as a refusal rule, not a workflow. No split UI, no split step in any trip flow |
| 4 | Multi-day tours; a "May 12–May 17" statement example | **1,451 of 1,522 loads deliver the same day they are picked up (95 %)**; 196 of 207 two-load driver-days deliver on one day (census §3) | Single-day runs at v1. No week-spanning statement rendering, no mid-trip handoff, minimal offline window |
| 5 | Phase 1 PR 1.2 ships `/fleet` CRUD screens | **4 truck numbers, 0 trailers, 0 `unitCount`** (census §4) | No `/fleet` CRUD UI. PR 1 ships models only; PR 1.2 is a thin selector with inline create |
| 6 | PR 1.3 "suggest equipment from legacy Driver fields" | 4 of 19 drivers have `truckNumber`; **0 have `trailerType`**; 0 have `unitCount` (census §4) | Stated as a near no-op. The suggestion path exists but is not a deliverable |
| 7 | The capacity engine consumes `Trailer.nominalVehicleCapacity` | The value **exists nowhere in production** (census §4) | Capacity checking is gated behind a named owner-data prerequisite (P-1). No capacity gate ships before the number exists |
| 8 | Ready gate: "no blocking PTI/DVIR defect exists" | **`PtiInspection` = 0 rows.** The PTI/DVIR module has never been used (census §4) | The gate is specified as *skip when no PTI record exists for the shift*, with that behaviour tested |
| 9 | VIN-level scan-to-confirm at pickup | **715 of 1,549 vehicles (46 %) carry a full 17-char normalized VIN** (census §2) | VIN confirm is a **soft** gate at v1 with a recorded override reason |
| 10 | Phases 7 and 8 build native trip read + execution early | **4 `LoadWorkflow` rows, 22 commands, 3 `MobileDevice` rows** (census §5) | v1 deferred it; the 2026-08-23 owner direction superseded that ruling. The native journey is implemented/tested behind `org_trip_pilot`; P-4 still blocks broad write graduation |
| 11 | Phase 10 adds trip expenses and reimbursement handling | **`DriverExpense` = 0 rows ever. `MobileFinanceCommand` = 0. `CodCollection` = 0** (census §5) | Deferred. Reimbursements are scoped OUT of every trip phase and recorded as a named prerequisite |
| 12 | Trip gross needs the P6 `operationalMoney` fallback path | **`LoadCompensation` covers 1,526 of 1,526 loads (100 %)**; `allocatedGrossCents` confirmed (census §6) | Fallback path deleted. Trip gross reads `LoadCompensation.allocatedGrossCents` and **throws** on missing (C-5, never `?? 0`) |
| 13 | Invent a snapshot mechanism for trip compensation lines | `SettlementLine` already carries `sourceType`, `sourceSnapshot` (jsonb), `policySource`, `overrideReason` (census §6) | Reuse the existing columns for the trip line. `TripCompensation.calculationSnapshot` remains the engine-side freeze |
| 14 | Void→re-settle is a theoretical path | **18 Voided settlements in production** against 103 Paid (census §6) | Trip release-on-void is a required test, not an assumption, and the void semantics are ruled explicitly (§12.5) |
| 15 | "Use existing org configuration infrastructure" for six trip flags | `OrgConfig` contains **exactly one row in all of production** (`onboarding_dismissed`) (census §7) | Feature-flag read path, caching, and default-when-absent semantics are **new work to specify and test** (§16.2) |
| 16 | Phase 0 selects a pilot organization | The original census found `org_default` held **1,522 of 1,526 loads**; the owner later created isolated `org_trip_pilot` | The historical “pilot is moot” ruling is superseded. Seed and enable only `org_trip_pilot`; prove `org_default` unchanged before and after rollout |
| 17 | `SettlementLine.kind` is extended with a `"trip"` member | `kind` is the **sign discriminator**: `computePayable` is `l.kind === "load" ? sum + l.amountCents : sum - l.amountCents` (src/lib/settlement.ts:89); `grossPay` filters `=== "load"` (:173); `totalWithheld` filters `!== "load"` (:178). **23 non-test call sites** branch on the literal | A bare `"trip"` member makes every trip earning **subtract**. Replaced by **PR 0-A**, the `EARNING_KINDS` refactor, which is a hard blocker on Phase 11 |
| 18 | §12.3 renders a statement section titled "TRIP T-2041" | In the settlement layer "Trip" **already means one load**: `StatementTripRow`'s key is `loadId` (src/lib/statement.ts:267-268), `const trips = input.loads.map(...)` (:398), the coverage label renders "\<n\> of \<n\> loads carry miles" (:574) | **PR 0-B** renames the existing misnomer to `StatementLoadRow` across 14 files in src/ (18 repo-wide) before Phase 11 |
| 19 | §12.2 locks Driver, then Settlement, then all candidate Trips and Loads | Measured order is **Settlement `FOR UPDATE` first for every PATCH** (src/app/api/settlements/route.ts:86), then Driver (:116), then the previous statement (src/lib/settlement-ledger.ts:69-79). Loads are deliberately **never** row-locked (route.ts:200-207) | Lock list replaced by the mechanism that exists: Settlement → Driver → conditional claim-and-throw. Global lock order stated as law |
| 20 | Trip settlement stamps `Trip.settledOnSettlementId` | Settled-load immutability rests on **two** signals: `settledOnSettlementId != null` **OR** a `kind="load"` line referencing the load (src/lib/load-settlement-guard.ts:51-61,94-97). A trip-settled load has neither | The trip line **claims both grains** — trip and child loads — with the same conditional `updateMany` + shortfall throw, and releases both on void |
| 21 | Trip tables declare composite tenant FKs to Driver and Vehicle | Driver carries only `@@index([orgId])` (prisma/schema.prisma:1408-1410); Vehicle only `@@unique([orgId, orderId, id])` / `([orgId, orderId, assignedLoadId, id])` (:254-256). PostgreSQL RI checks **always bypass row security**, so a single-column FK is satisfiable cross-tenant | PR 1 adds `Driver_orgId_id_key` and `Vehicle_orgId_id_key` — index builds over a superset of the primary key, so they cannot fail on live data |
| 22 | `@@unique` on `Truck.unitNumber`, `Trailer.unitNumber`, `TripLoad`, `VehicleMovement`, `TripCompensation` | C-1 standing rule: a full unique on a soft-delete table burns the key forever (docs/DEFECT_LOG.md:37-39); precedent `Settlement_active_period_key ... WHERE "status" <> 'Voided'` (prisma/migrations/20260705000000_settlement_partial_unique_void/migration.sql:24,32-34) | Six shapes corrected to demoted `@@index` + hand-written partial unique with a `_key` suffix |
| 23 | `@@unique([orgId, tripId, sequence])` on `TripStop` plus drag-and-drop reorder in PR 4.2 | Prisma `@@unique` emits a plain `CREATE UNIQUE INDEX`, checked row-by-row mid-statement. The natural `UPDATE ... SET sequence = sequence + 1` raises 23505 on the **first** non-append reorder. The repo's only positional writer deliberately avoids shifting (src/lib/p6/vehicle-writer.ts:208-218) | Settled in PR 2.1, not PR 4.2: immediate unique retained, **two-phase rewrite is the only sanctioned reorder**, `DEFERRABLE` rejected |
| 24 | Invariant 12: "the existing test dynamically inventories every `orgId` table and fails if FORCE RLS or the tenant policy is missing" | `grep -c relrowsecurity src/lib/rls-coverage.test.ts` = **0**. It checks FORCE only, counts policies by NAME without reading `qual`, and runs as the CI superuser which bypasses RLS (src/lib/rls-coverage.test.ts:106-115). The five PTI tables shipped 2026-08-06 with zero behavior fixtures and CI stayed green | Invariant 12 split into four artifacts with two NEW test files per schema phase (§4.12, §15.2) |
| 25 | §5.6: "Advisory lock on request ID" | A requestId-keyed lock serializes **replays only**. The repo's precedent takes BOTH the requestId lock and a row lock (src/lib/mobile/workflow-server.ts:176-183) | Every trip mutation takes `${orgId}:trip:${tripId}` as its first statement, requestId as a second key, `$executeRaw` only (C-20; src/lib/advisory-lock.ts:5-23) |
| 26 | "Optimistic `expectedVersion` / server rejection of stale edits" | Read-compare-write is not atomic under READ COMMITTED; `withOrg` is deliberately READ COMMITTED (src/lib/with-org.ts:64-77). The working precedent is a one-statement CAS (src/lib/needs-attention/decision-claim.ts:381-405) | `expectedVersion` is mandated as a one-statement CAS branching on an affected count of exactly 1 |
| 27 | `Load.driverId` remains a "compatibility projection" of `Trip.driverId` | `driverId`/`driverAssigned` are in both the `UPDATE OF` list and the ROW comparison of `p6_guard_shared_load_mutation`, which RAISEs without the canonical-write marker (prisma/migrations/20260716230000_p6_canonical_writer_split/migration.sql:52-104; marker at src/lib/p6/legacy-sync.ts:414). The loads PUT re-derives the money split with the new driver's margin (src/app/api/loads/route.ts:255-282) | The projection is redefined as a **call into the canonical driver-assignment path**, not a column write, and it refuses the whole release rather than partially projecting |
| 28 | §13 puts `economics.ts`, `capacity.ts`, `read.ts`, `command-store.ts` in one flat folder | C-8: `load-money.ts`'s own header states the zero-server-import rule verbatim (src/lib/load-money.ts:1-19), and §11.2 requires `economics.ts` to consume `operationalMoney`. `tsc` and `vitest` stay green while `npm run build` fails on "Can't resolve 'dns'" — and `migrate-deploy` has already applied the migration by then (package.json:7) | `src/lib/trips` is explicitly tiered; `import "server-only"` as line 1 on the server tier; cross-tier imports are `import type` only |
| 29 | Status vocabularies live with the repo's other `as const` + `z.enum` sets | `src/lib/validation.ts` is 906 LOC and **pinned at 906** in scripts/check-loc.mjs:101 — appending one line fails `npm run check:loc` in CI (.github/workflows/ci.yml:83-91) | Vocabularies go in NEW zero-server-import modules: `src/lib/fleet-vocabulary.ts`, `src/lib/trips/vocabulary.ts` |
| 30 | Deployment order step 1 "Migrations", step 2 "RLS verification" | Both run **inside the Vercel build**: `prisma generate → migrate-deploy.mjs → assert-rls-role.mjs → next build` (package.json:7; scripts/migrate-deploy.mjs:22-43,45-73; scripts/assert-rls-role.mjs:16-52) | Restated as one automatic step, plus a NEW post-deploy live-Neon measurement of `pg_class`/`pg_policies`, because `assert-rls-role.mjs` inspects only the connecting role |
| 31 | Phase 2 PR 2.1 lists "Trip sequence/counter" with no mechanism | Zero `CREATE SEQUENCE`, zero `SERIAL`, zero `@default(autoincrement())` anywhere in schema or migrations. The only precedents are the AppConfig ON-CONFLICT counter (src/lib/invoice.ts:181,199-207) and `Settlement.statementNumber`'s FOR-UPDATE-plus-count | AppConfig counter named, keyed `trip_seq:{orgId}`, gaps tolerated, placed as the **last** statement before the Trip insert |
| 32 | `DriverCompensationPolicy.percentBps` introduces the driver rate | Draft v0 never mentioned `Driver.marginPercent` — the field that currently determines every driver's pay (prisma/schema.prisma:1362; src/lib/money.ts:214-230, consumed at src/app/api/loads/route.ts:263-266 and src/lib/loads/create.ts:193-196). Production spread: 1 driver at 0 %, 9 at 12 %, 2 at 30 %, 1 at 63 %, 6 at 70 % (census §4) | §5.7 "Relationship to `Driver.marginPercent`" states polarity, precedence, and a named converter; unresolvable policy **throws a typed 409**, never falls back |
| 33 | No mention of work already in flight | Ant Design 6 burndown baseline is **120** and `src/lib/antd-migration-guard.test.ts:120-124` asserts `measured <= baseline`; the mobile Phase 5 physical-device gate has no passing run recorded in docs/mobile/phase-5/PHYSICAL_DEVICE_GATE.md and remote push requires a paid Apple Developer account the org does not have (docs/mobile/PHASED_EXECUTION_PLAN.md:382); Needs Attention `ATTENTION_KINDS` is a closed 9-value vocabulary under signed policy (src/lib/needs-attention/types.ts:57-67) | A.2 records a decision per programme |
| 34 | §8.3 "Use existing `dnd-kit`" | `@dnd-kit/core` and `@dnd-kit/accessibility` are declared; **`@dnd-kit/sortable` is not installed at all** (package.json:40-41). The three existing DnD surfaces (six files importing `@dnd-kit`) hand-roll reorder on bare `DndContext` | Stop reordering follows the existing hand-rolled pattern; adding a package is a locked-stack decision, not an assumption |
| 35 | Phase gates such as "dispatcher can manage several live trips from one screen" | Not falsifiable; a ~14-active-driver fleet may never reach "several live trips" | Every gate in §14 is now a command or query with an expected result |
| 36 | — (not addressed) | **24 loads have `deliveryDate` before `pickupDate`** (census §3) | Logged as a separate pre-existing data-quality defect. Trip sequencing must not inherit it; the day-run builder groups on `pickupDate` only |

## A.2 Work in flight, and the ordering decision for each

Three programmes are live on the exact surfaces this plan touches. Each gets a ruling.

1. **Ant Design 6 migration.** `antd-migration-baseline.json` records 120 legacy-kit
   importers and `src/lib/antd-migration-guard.test.ts:120-124` asserts
   `measured <= baseline` — a ratchet, not a per-file ban.
   **Ruling:** every trip and fleet surface is antd-native from its first line, per the
   hard UI constraints in §8.6; pages mount `@/components/kit/app-shell`; the burndown
   count is unchanged on every trip UI PR. *Coordination note, no in-repo source:* the
   antd programme's P2 phase schedules dispatch-board, the kanban/week boards and
   load-drawer for migration; trip work must not edit those files concurrently. No
   document in this repository records that schedule — a coordination claim, not a
   measured fact.

2. **Mobile.** Census §5 measures 4 `LoadWorkflow` rows, 22 commands and 3
   `MobileDevice` rows in all of production; the Phase 5 physical-device gate has no
   passing run recorded. The paid Apple account prerequisite P-5 is now closed.
   **Current ruling:** the native Trip journey is implemented/tested behind the isolated
   pilot, with release notifications proven server-side at most once. P-4 still blocks
   broad write graduation until the signed physical-device journey passes (§9).

3. **Needs Attention queue.** `ATTENTION_KINDS` is a closed 9-value vocabulary
   (src/lib/needs-attention/types.ts:57-67) under the signed `na-policy-v1`.
   **Ruling:** trip exceptions **fork** — they surface on the trip detail drawer and the
   command board, not in `/agents`. Extending `ATTENTION_KINDS` is a signed-policy
   version bump out of scope for every trip phase; revisit only if trip exceptions
   actually accumulate.

## A.3 Criticisms that were raised and adjudicated as losing

Recorded so they are not re-litigated:

* **Composite tenant FK from `Trip.settledOnSettlementId` to Settlement.** Rejected.
  Load's sibling pointer is single-column with `onDelete: SetNull`
  (prisma/schema.prisma:527) and the void release path is written for exactly that shape
  (src/app/api/settlements/route.ts:275-282). The settlement id is server-derived inside
  the finalize transaction, never client-supplied. Trip mirrors Load exactly.
* **Carry `orderId` on `VehicleMovement` to reach `Vehicle(orgId, orderId, id)`.**
  Rejected. `@@unique([orgId, id])` on Vehicle is one index-only line that cannot fail
  and needs no synchronization.
* **Fix `rls-coverage`'s unqualified `pg_class` probe in PR 1.** Rejected for PR 1
  scope: its table list is already sourced from `information_schema ... WHERE
  table_schema = 'public'` and the new DDL test's probe is schema-qualified. Worthwhile
  cleanup, not a trip blocker.
* **Keep `kind='load'` for trip earnings and discriminate on a nullable `tripId`.**
  Rejected: the DB could no longer enforce `kind='load' → loadId NOT NULL`,
  `buildCodPolicySnapshotForFinalize` would collect undefined loadIds
  (src/lib/settlement-assembly.ts:118-121), and `isLoadSettled`'s
  `count({ kind: "load", loadId })` plus the two p6 PROTECTED_EVIDENCE gates would key
  on a value that no longer means "one load's pay." Take the `EARNING_KINDS` refactor.
* **Add a `payer` column to `DriverExpense` in the trip migration.** Rejected from trip
  scope — the gap is real but it changes the semantics of an existing money table and
  belongs to a reimbursement PR with its own backfill decision (§11.3, O-5).
* **Name the settlement-surface concept "Dispatch" or "Run" to dodge the
  `StatementTripRow` collision.** Rejected: everything else calls it a Trip, and a
  statement saying "Dispatch" for the same object is user-visible incoherence in the one
  document a driver reads most carefully. Rename the existing misnomer instead (PR 0-B).

---

# Open structural questions

Four judgement calls the plan's author flagged for review. Assessed here; none is
overturned by this revision.

1. **`VehicleMovement` kept in the trip spine (PR 2.1) rather than deferred.** Agree.
   It is the only join between a load and its two stops, and three spine features read
   it directly: the `AllDelivered` derivation (§7), the onboard-count timeline (§8.4),
   and the pickup-before-delivery invariant made structural by its composite FKs (§5.5).
   Deferring the table would mean migrating it later into the middle of the
   composite-FK web — far more dangerous than carrying one row per load now. The plan
   already defers the per-vehicle *surfaces*; table-now / surfaces-later is the right
   cut.

2. **`TripCompensationLoad` introduced without appearing in any source input.** Agree,
   with one caveat. It closes a demonstrated double-pay hole — sequential memberships
   funding two confirmed compensations with nothing detecting it (§5.7) — with a minimal
   shape (one table, one partial unique, same-transaction writes) that follows the
   repo's freeze-with-snapshot doctrine, and the census proved void/re-settle is
   exercised (18 voided settlements). The caveat: it is a new money table no adversarial
   reviewer has yet examined — PR 11.1's review must treat it as that PR's highest-risk
   element.

3. **PR 0-C (settlement seam split) elevated to a numbered prerequisite on the author's
   own initiative.** Agree. The LOC arithmetic makes it mechanical: `statement.ts` sits
   at 594 of 600 and Phase 11 must add a trip section to it, so the split happens either
   as a clean zero-behavior PR now or as an unreviewable tangle inside a money PR later.
   The rationale — a money-path refactor and a money-path feature must not review each
   other in one PR — is this repo's standing adversarial-review rule, and the split
   mirrors the `settlement-ledger.ts`/`settlement-assembly.ts` precedent.

4. **Phase 1 (fleet assets first) retained rather than dropped.** Agree, with a
   sequencing reservation. PR 1 is forced — `Trip.truckId`/`trailerId` need the tables,
   PR 2.1's composite FKs need `Driver_orgId_id_key`/`Vehicle_orgId_id_key` — and the
   census already stripped it to models-only. The reservation is PR 1.3/1.4: with 4
   truck numbers, 0 trailers and 0 PTI rows, Load equipment columns and PTI links
   deliver nothing usable before trips exist and could be resequenced after Phase 3
   without breaking any dependency; keeping them in Phase 1 groups the schema churn,
   a defensible trade. Not overturned.
