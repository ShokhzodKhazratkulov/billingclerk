# Trip Operations — Phase 0 Production Census

**Measured:** 2026-08-11 against the live production database.
**Source:** Neon project `winter-thunder-86883063` (JKX), branch `br-cold-breeze-aixekvvt`
(`production`), database `neondb`, role `neondb_owner` (`rolbypassrls = true`, so these
counts are unfiltered by RLS — verified, not assumed).
**Method:** read-only SQL. Scripts: `scratchpad/trip-census.sql`, `scratchpad/trip-census2.sql`.
**Scope note:** 84 tables in `public`; 64 have RLS enabled *and* forced.

This document is the evidence base for
`docs/TRIP_BASED_EXPERIENCE_IMPLEMENTATION_PLAN.md`. Every scope decision in that
plan that cites production reality must cite a number from here.

---

## 1. Headline: the trip thesis is confirmed, but not for the reason the plan assumes

The draft plan justifies Trip Operations through **multi-vehicle loads** (one load
carrying 8 cars across 6 stops). Production says that is not this business.

What production actually shows is **multi-load, single-day, multi-stop driver runs**.

| Signal | Measurement | Consequence |
| --- | --- | --- |
| Loads carrying >1 vehicle | **13 of 1,526 (0.9 %)** | Per-vehicle execution machinery is near-dead weight at v1 |
| Driver-days carrying >1 load | **487 of 539 (90 %)** | The aggregation unit is the LOAD, not the vehicle-within-load |
| Order → Load splits | **0** — 1,526 orders, 1,526 loads, all 1:1 | The plan's "split the load under the Order first" rule has no precedent in data |
| Pickup→delivery same day | **1,451 of 1,522 (95 %)** | Trips are single-day runs, not multi-day tours |

**The product is: group a driver's same-day loads into one ordered multi-stop run,
check sequence and capacity, and pay the driver for the run.** Everything the draft
plan builds on top of the per-vehicle grain is speculative until multi-vehicle loads
actually appear.

---

## 2. Load and order shape

Total loads **1,526** across all orgs. Effectively single-tenant: `org_default`
("JKX Logistics LLC") holds **1,522**; the remaining four are P5 test fixtures
holding 1 load each, plus four sibling fixture orgs holding 0.

```
status       count
Delivered     1514
Pending          9
InTransit        3
```

```
vehicleCount  loads
1             1513
2               13
```

```
loads_per_order   orders
1                   1526
```

All 1,522 production loads were created inside the last 90 days — this is a bulk
historical import, so `createdAt` carries no operational signal. Use `pickupDate`.

### Vehicle rows

1,549 `Vehicle` rows, 1,539 live (10 voided). Every row is assigned to a load.

```
source                      count
legacy-flat                  1483
legacy-count-placeholder       53
manual                         13
```

VIN coverage is **715 of 1,549 (46 %)** with a full 17-character normalized VIN.

**Consequence:** a trip execution flow that requires VIN-level scan-to-confirm at
pickup would fail or need an override on roughly half of today's cargo. VIN capture
must be a soft gate at v1, not a hard one.

---

## 3. The real trips: multi-load driver-days

Loads per driver per pickup day, all time:

```
loads/day   driver-days
1                    52
2                   207
3                   142
4                    84
5                    32
6                    18
7                     2
8                     2
```

Last 180 days shows the same shape (43 / 183 / 104 / 69 / 25 / 14 / 2 / 2), so this
is current behaviour, not an import artifact.

These are genuinely multi-stop, not repeat runs on one lane. Distinct origins and
destinations within a driver-day:

| loads | origins | dests | driver-days | implied stops |
| --- | --- | --- | --- | --- |
| 2 | 2 | 2 | **122** | 4 |
| 3 | 3 | 3 | **57** | 6 |
| 3 | 3 | 2 | 20 | 5 |
| 3 | 2 | 3 | 14 | 5 |
| 4 | 4 | 3 | 22 | 7 |
| 4 | 3 | 3 | 16 | 6 |
| 4 | 4 | 4 | 13 | 8 |

Cross-broker runs are routine — of the 487 multi-load driver-days, **188 span 2
brokers, 68 span 3, 14 span 4**. This validates the plan's core financial rule:
*billing stays at the load/order grain while the driver earns at the trip grain.*

Largest observed runs:

```
driver                      day          loads brokers origins dests  gross
cmr18ibz10001...  2026-02-13      8       3       6      5   $2,506.25
cmr18ibxw0000...  2026-03-11      8       1       1      1   $2,800.00
cmr18ibxw0000...  2026-04-07      7       1       6      1   $2,100.00
cmr18ibxw0000...  2026-02-09      6       3       6      4   $3,500.00
cmr18ibxw0000...  2026-02-11      6       4       5      5   $2,505.00
```

The 2026-02-13 row — 8 loads, 3 brokers, 6 origins, 5 destinations — is the real-world
analogue of the plan's §18 definition-of-done scenario, and it already happened.

### Trips are single-day

Delivery-day spread within a same-day pickup group:

```
loads  delivery_days  driver-days
2      1                      196
2      2                       11
3      1                      133
4      1                       78
5      1                       29
6      1                       17
```

Pickup→delivery gap across all loads:

```
gap_days  loads
0          1451
1            32
negative      24   (data-quality: delivery recorded before pickup)
2..8          16
```

**Consequences:** multi-day offline trip download, mid-trip driver handoff, and
week-spanning statements (the plan's "May 12–May 17" example) are not this
business at v1. Also flagged: **24 loads have `deliveryDate` before `pickupDate`** —
pre-existing data quality issue, unrelated to trips, worth its own cleanup.

---

## 4. Fleet assets: essentially no data exists

```
drivers                  19
active                   14
has truckNumber           4   (4 distinct values)
has trailerType           0
has unitCount             0
has weeklyCarCapacity     4
marginPercent > 0        18
```

`PtiInspection`: **0 rows.** The PTI/DVIR module shipped but has never been used in
production.

**Consequences — these hit the draft plan directly:**

1. Draft PR 1.3 ("suggest equipment from legacy Driver fields") has **4 truck numbers
   and zero trailer records** to suggest from. It is close to a no-op.
2. `Trailer.nominalVehicleCapacity` is the input the entire capacity engine depends
   on, and **it does not exist anywhere in production today**. It must be typed in by
   the owner before any capacity check can return a meaningful answer.
3. The Ready-gate condition "no blocking PTI/DVIR defect exists" would evaluate
   against an empty table — vacuously passing (useless) or unconditionally blocking
   (breaks release). It must be explicitly specified as *skip when no PTI record
   exists for the shift*, and that behaviour must be tested.
4. Building `/fleet` CRUD screens as the first user-visible deliverable produces a
   management UI for **4 trucks and 0 trailers** before any trip capability exists.

### Driver pay models are genuinely mixed

```
marginPercent  drivers
0                    1
12                   9
30                   2
63                   1
70                   6
```

`Driver.marginPercent` is the company's cut. A 12 % cut (9 drivers) and a 70 % cut
(6 drivers) are different commercial relationships — owner-operator versus company
driver. This is real justification for `DriverCompensationPolicy` with an
`executionScope`, and it also means trip pay cannot assume one basis.

---

## 5. Native execution is effectively unused

```
LoadWorkflow rows            4     (2 Completed, 2 VinVerified)
LoadWorkflowCommand         22
MobileDevice                 3
MobileFinanceCommand         0
CodCollection                0
DriverExpense                0
LoadInspection               4     (all 4 carry vehicleId)
```

**Consequence:** the draft plan's Phases 7, 8, and 10 (native trip read, native trip
execution, trip expenses/closeout) target surfaces with **zero to four rows of
production usage**. Building offline trip execution before web trip planning has
proven itself is dark code by definition. Trip expenses in particular extend a table
that has never received a single row.

---

## 6. The money core is solid — and better than the plan assumes

`LoadCompensation` coverage is **1,526 of 1,526 loads (100 %)**.

```
LoadCompensation:  id, orgId, orderId, loadId,
                   allocatedGrossCents, driverPayCents, netProfitCents,
                   allocationStatus, createdAt, updatedAt
```

* The plan's cited field name **`allocatedGrossCents` is CONFIRMED**.
* Because coverage is 100 %, the plan's "P6 compatibility period / `operationalMoney`
  fallback" caveat for trip gross is **moot in production** — trip gross can read
  `LoadCompensation` directly. Keep the throw-on-missing behaviour (never `|| 0`,
  per defect class C-5), but do not build a fallback path around a case that does
  not occur.

`SettlementLine` as it exists today:

```
id, orgId, settlementId, kind, loadId, label, amountCents, createdAt,
planId, recurringDeductionId, sourceType, proposedAmountCents,
codPolicy, policySource, overrideReason, sourceSnapshot (jsonb),
waivedAt, waivedReason
```

```
kind             lines    cents
load              1564   36,080,225   ($360,802.25)
advance             51    6,183,409
cod-collected       51       50,000
deduction           46    1,191,577
```

```
Settlement status   count
Paid                  103
Voided                 18
Finalized               1
Draft                   1
```

* Today's `kind` values are exactly `load | advance | cod-collected | deduction` —
  the plan's enumeration is correct, and `trip` is the only addition needed.
* **There is no `tripId` column** — confirmed, the plan's addition is required.
* The table already carries `sourceType`, `sourceSnapshot` (jsonb), `policySource`,
  and `overrideReason`. The plan proposes inventing a snapshot mechanism for trip
  compensation; it should **reuse `sourceSnapshot`** instead.
* 18 voided settlements means the void→re-settle path is exercised in production,
  not theoretical. Trip release-on-void must be tested against that reality.

---

## 7. Feature-flag infrastructure is thinner than the plan claims

`OrgConfig` is a `key`/`value`/`isSecret` table. Production contains **exactly one
row**:

```
orgId        key                    value
org_default  onboarding_dismissed   1
```

The plan says to "use existing org configuration infrastructure" for six trip flags.
The table exists, but it has never been used as a feature-flag store. Whatever read
path, caching, and default-when-absent semantics the trip flags need must be treated
as **new work to specify and test**, not as infrastructure to lean on.

---

## 8. Direct consequences for the implementation plan

| # | Census finding | Required plan change |
| --- | --- | --- |
| 1 | 90 % of driver-days are multi-load; 0.9 % of loads are multi-vehicle | Re-anchor the plan on multi-load trips. Demote per-vehicle machinery (`VehicleMovement` detail, Phase 9 evidence) below the trip spine |
| 2 | 95 % of loads deliver the same day they are picked up | Cut multi-day trip assumptions from v1: no week-spanning statements, no mid-trip handoff, far simpler offline window |
| 3 | 0 trailers, 0 `unitCount`, 4 truck numbers | Fleet CRUD is not a valuable first deliverable. Keep the models (cheap FK targets); replace the `/fleet` UI phase with a thin selector + inline create |
| 4 | `nominalVehicleCapacity` exists nowhere | Capacity checking cannot ship until the owner enters capacity. Make that an explicit gated prerequisite, not an assumed input |
| 5 | `PtiInspection` = 0 rows | Specify and test the Ready-gate's behaviour when no PTI record exists |
| 6 | 46 % VIN coverage | VIN confirm at pickup is a soft gate at v1 |
| 7 | 4 `LoadWorkflow` rows, 3 devices, 0 expenses | Defer native trip execution and trip expenses until web trip planning is in real use |
| 8 | `LoadCompensation` 100 % coverage; `allocatedGrossCents` confirmed | Drop the `operationalMoney` fallback path for trip gross; keep throw-on-missing |
| 9 | `SettlementLine` already has `sourceSnapshot`, `sourceType`, `overrideReason` | Reuse them for trip lines instead of inventing a parallel snapshot |
| 10 | 18 voided settlements in production | Void→re-settle for trips must be tested, not assumed |
| 11 | One real org; `OrgConfig` has one row ever | "Pilot organization selection" is moot. Feature-flag plumbing is new work |
| 12 | 24 loads have `deliveryDate` < `pickupDate` | Pre-existing data-quality defect; log separately, do not let trip sequencing inherit it |

---

## 9. Reproducing this census

```bash
neonctl auth                       # account owning org-withered-shape-54233153 (Family)
P=winter-thunder-86883063
O=org-withered-shape-54233153
CS=$(neonctl connection-string production --project-id $P --org-id $O \
      --database-name neondb --role-name neondb_owner)
psql "$CS" -f scratchpad/trip-census.sql
psql "$CS" -f scratchpad/trip-census2.sql
```

Two environment notes for whoever repeats this:

* The Neon compute host (`ep-*.c-4.us-east-1.aws.neon.tech`) does **not** resolve
  under the agent sandbox — the `*.neon.tech` allowlist entry does not span
  multi-label subdomains. These queries were run with the sandbox disabled.
* `neondb_owner` carries `rolbypassrls = true`. That is why these counts are
  complete. A census run as `rls_app` would silently return 0 rows for every
  tenant table — check `rolbypassrls` before trusting any "no rows" result.
