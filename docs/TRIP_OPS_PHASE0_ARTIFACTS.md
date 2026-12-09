# Trip Operations — Phase-0 paper artifacts (plan item O-4)

**Status:** delivered 2026-08-11, EXCEPT the capacity matrix, which is blocked on **P-1**
and marked as such below rather than invented.

O-4 in `TRIP_BASED_EXPERIENCE_IMPLEMENTATION_PLAN.md` §1.4 owes five artifacts before
PR 2.1: a domain glossary, a status transition table, a role/action matrix, a capacity
block/override matrix, and a settlement source matrix. This is that document.

Everything here is derived from the plan's own rulings and from the production census in
`TRIP_OPS_PRODUCTION_CENSUS.md`. Where the plan is silent, this document says so instead
of inventing a rule.

---

## 1. Domain glossary

The words below have exactly one meaning in this codebase. Several of them had two
before Trip Operations started, which is why PR 0-B exists.

| Term | Means | Does NOT mean |
| --- | --- | --- |
| **Load** | The billing grain. One broker booking. Still the unit the customer is invoiced for, before and after trips exist. | A physical vehicle. A trip. |
| **Trip** | One driver's ordered, same-day, multi-load run. The EXECUTION grain. | A single load. See below. |
| **"trip" in the settlement layer (legacy)** | Historically ONE LOAD — `StatementTripRow`'s key is `loadId`. Being renamed to `StatementLoadRow` by PR 0-B. | The `Trip` entity. These are different grains that shared a word. |
| **TripLoad** | Membership: this load is on this trip. Soft-removable, history retained. | An ordering. Order lives on `TripStop`. |
| **TripStop** | A place the driver goes, with a `sequence`. | A load. One stop can serve several loads. |
| **VehicleMovement** | The join tying one vehicle on one load to its pickup stop and its delivery stop. Effectively one row per load at v1. | A GPS ping or a status feed. |
| **Direct load** | A load executed WITHOUT a trip, through the existing `LoadWorkflow` path. Remains fully supported. | A legacy mode being deprecated. |
| **Execution scope** | Which pay regime applies: `Trip` or `Direct`. | A permission. |
| **`percentBps`** | The **driver's** share, 0–10000 basis points. | The company's cut. |
| **`Driver.marginPercent`** | The **company's** keep, Float 0–100. **Opposite polarity** to `percentBps`. | The driver's share. |
| **Gross** | What the broker pays, integer cents. | Driver pay. |
| **AllDelivered** | Freight is down. System-derived. | Payable. |
| **Completed** | The OFFICE agrees the run is closed. **This is the settlement predicate.** | Freight is down. |
| **Burned trip number** | A number consumed by a cancelled trip and never reissued. Gaps are expected. | A bug. |

### The one naming trap

`trip` meant *one load* in the settlement layer for the life of this repo. Real trips are
a **different grain**: one trip carries many loads. Any code that reads "trip" in
`statement.ts`, `statement-pdf.tsx`, `settlement-contract.ts` or the mobile app is talking
about a LOAD until PR 0-B lands. Check the key: if it's `loadId`, it's a load.

---

## 2. Status transition table

Statuses mirror `Trip_status_check` and `src/lib/trips/vocabulary.ts`. `Cancelled` is
reachable from every pre-`Completed` state.

| From | To | Trigger | Gate |
| --- | --- | --- | --- |
| — | `Planning` | Trip created | Trip number allocated from the `trip_seq:{orgId}` counter |
| `Planning` | `Ready` | Office marks ready | **All readiness rules, §3 below**, re-read inside the trip advisory lock |
| `Ready` | `Planning` | Office edits the plan | Any readiness input changes |
| `Ready` | `Released` | Office releases | CAS on `(id, orgId, version, status='Ready')`; readiness RE-RUN inside the lock; canonical driver projection; exactly ONE driver notification |
| `Released` | `InProgress` | Driver departs the start anchor, or arrives at the first active stop | — |
| `InProgress` | `AllDelivered` | **System-derived**: every active `VehicleMovement` is `Delivered` or `Removed` | Not office-controlled |
| `AllDelivered` | `Completed` | Office closes | BOL/POD review, damage exceptions, COD evidence, actual mileage, trip compensation. Owner/admin may override a NON-safety warning with a reason |
| any pre-`Completed` | `Cancelled` | Office cancels | **MUST stamp `removedAt` on every `TripLoad` in the same transaction**, or delivered loads strand between settlement pools and the driver is silently never paid |

### Milestones, not statuses

`driverAcknowledgedAt` timestamps the driver having seen the run. It moves nothing.
Modelling it as a status would double the state space for a transition nobody can act on.

### Irreversibility

`Completed` is terminal. `Cancelled` is terminal. A confirmed `TripCompensation` on a
cancelled trip must be **explicitly voided** — cancellation and voiding are two separate
audited actions, never one cascade.

### What `InProgress` freezes

Load removal restricted · stop reordering behind the current stop prohibited ·
driver/truck/trailer replacement creates a NEW trip · new pickups only by formal
amendment · a stop referenced by any non-removed `VehicleMovement` cannot be cancelled
without repointing those movements in the same transaction.

---

## 3. Readiness rules (the `Planning → Ready` gate)

Every rule is evaluated **server-side, inside the trip advisory lock, on state re-read
within the lock**. A rule evaluated before the lock is a rule that can be raced.

| # | Rule | Status |
| --- | --- | --- |
| R1 | At least one active load | Enforceable now |
| R2 | Every active vehicle has a pickup AND a delivery stop **on this trip** | **Structural** — the 3-column composite FK makes violation impossible, not merely checked |
| R3 | Every pickup precedes its delivery | Enforceable now |
| R4 | Driver, truck and trailer assigned; driver and equipment active | Enforceable now |
| R5 | **No already-settled load** — `settledOnSettlementId` set, OR any earning-kind `SettlementLine` references it | Enforceable now. **This is a money guard**: without it a load settled direct in March is paid again on a May trip |
| R6 | No load simultaneously in another active trip | **Structural** — `TripLoad_active_load_key` partial unique |
| R7 | No load has an already-started Direct Load workflow | Enforceable now |
| R8 | **Capacity** | **BLOCKED ON P-1** — see §4 |
| R9 | **PTI** — skip when no PTI record exists for the shift | Enforceable now. Neither vacuously passing nor unconditionally blocking; **both behaviours are tested** |

R5 depends on `EARNING_KINDS`, which is why PR 0-A had to ship first: `SettlementLine.kind`
was the sign discriminator, and a `trip` member would have SUBTRACTED driver pay.

---

## 4. Capacity block/override matrix — **BLOCKED ON P-1**

`Trailer.nominalVehicleCapacity` is a NOT NULL column as of migration
`20260811160000_fleet_assets_foundation`, but **production contains zero trailers**, so
no real capacity value exists anywhere in the system.

**Ruling, restated:** the capacity rule does not evaluate and does not block until a
capacity value is present. It is not vacuously true and it is not a hard block — it is
*skipped*, and the skip is visible in the UI.

| Onboard vs nominal | Result | Override |
| --- | --- | --- |
| capacity absent | Rule SKIPPED, surfaced as "capacity not evaluated" | n/a |
| onboard ≤ nominal | Pass | n/a |
| onboard > nominal | **Blocks Ready** | Owner/admin only, `requireRole` enforced SERVER-side (C-2), reason required and stored |

**Weight-based capacity is additionally blocked, and this is new information.** The plan
assumed P-3 was a parse-and-backfill of the free-text `Vehicle.vehicleWeight` column.
Measured against production 2026-08-11: 1,549 vehicles, **17 non-null values, every one an
empty string, and zero rows containing any digit**. There is nothing to parse. P-3 is
therefore an owner **data-entry** problem of the same class as P-1, not an engineering
task, and no weight rule can evaluate until data exists.

Rows in this matrix cannot be finalised until P-1 supplies at least one real capacity.

---

## 5. Role / action matrix

Every row is enforced **server-side**. Defect class C-2 is "display-only guard not
enforced": a hidden button is not a permission.

| Action | Driver | Dispatcher | Owner / Admin |
| --- | --- | --- | --- |
| View trip | own only | all | all |
| Create trip / add / remove load | — | ✅ | ✅ |
| Reorder stops (two-phase, in-lock) | — | ✅ | ✅ |
| Assign driver / truck / trailer | — | ✅ | ✅ |
| Mark Ready | — | ✅ | ✅ |
| **Override a capacity block** | — | ❌ | ✅ reason required |
| Release | — | ✅ | ✅ |
| Report arrival / departure / pickup / delivery | ✅ own trip | ✅ | ✅ |
| Cancel a stop | — | ✅ | ✅ |
| Cancel a trip | — | ✅ | ✅ |
| Complete a trip | — | ❌ | ✅ |
| **Override a non-safety closeout warning** | — | ❌ | ✅ reason required |
| **Override a SAFETY exception or undelivered vehicle** | — | ❌ | **❌ nobody** |
| Confirm / void trip compensation | — | ❌ | ✅ |

The last row of overrides matters: undelivered vehicles and critical safety exceptions are
**not overridable by anyone**. That is a deliberate hard stop, not a missing permission.

---

## 6. Settlement source matrix

Which pool pays for a load, and from which record. The two pools must never both claim
the same load — that is double payment.

| Load's execution | Pay source | Period predicate | Line kind |
| --- | --- | --- | --- |
| **Direct** (no trip) | `LoadCompensation.driverPayCents`, derived via `Driver.marginPercent` | Load `deliveryDate` | `load` |
| **Trip-executed** | `TripCompensation.driverPayCents`, resolved by `DriverCompensationPolicy` with `executionScope='Trip'` | **`Trip.completedAt`** — NOT `allDeliveredAt` | `trip` |

### Rules that keep the pools disjoint

1. **`EARNING_KINDS = {load, trip}`.** Both ADD. Everything else subtracts. Shipped in
   PR 0-A (`#338`) precisely because `kind === "load"` was the sign discriminator at 22
   sites and a `trip` member would have subtracted the driver's pay.
2. **A settled load cannot join a trip** (readiness R5).
3. **Cancelling a trip stamps `removedAt` on every membership**, returning its loads to the
   direct pool. Skip this and the loads sit in neither pool.
4. **No push-down at v1.** Confirmed trip pay is NOT written back into
   `LoadCompensation.driverPayCents`. Consequence, stated rather than discovered: per-load
   margin analytics are knowingly WRONG for trip loads, so trip-load rows are **gated out**
   of `cockpit-engine`'s margin reporting until §12 lands.
5. **An unresolvable policy on a non-`Manual` basis THROWS** (mapped to 409). It never
   falls back to `marginPercent`. Cross-org `policyId` is *writable* (RI bypasses RLS) but
   *unreadable* (RLS filters it), so the null branch is genuinely reachable in production —
   and a silent fallback would pay the wrong basis while recording a `policyId` the org can
   never resolve.
6. **Every bps→cents multiply routes through `money.roundCents`**; every gross/pay pair
   through `settleManual`. No inline arithmetic.

---

## 7. What this document does NOT settle

- **Capacity thresholds** — blocked on P-1 (§4).
- **Weight rules** — blocked on the re-scoped P-3 (§4).
- **Mileage-derived pay** (`PerMile` basis) — blocked on P-2, the segment-distance service.
  P-2 is viable: `LaneDistance` holds 787 cached rows and 1,227 of 1,526 loads already
  carry `distanceMiles`.
- **Anything native** — blocked on P-4 (a passing physical-device gate) and P-5 (paid
  Apple Developer enrollment).

Nothing outside §1.4 of the plan is undecided.
