# P6 — Order / Load / Vehicle normalization

**Status (2026-07-16):** Phase 1 additive schema and the guarded compatibility application writer are live in production by explicit owner consent. Phase 2 compatibility triggers and the idempotent backfill are implemented and proven on isolated Neon clones; the migration is applied only after the guarded deployment has drained old instances. Read cutover, split-money, inspection, and contract phases remain separately gated by this rollout plan.

This compatibility foundation does **not** make multi-Vehicle ingestion complete:
the current AI/form contract is still flat and can carry only one VIN/detail set.
The bridge preserves that observed row and represents the remaining declared
count as review-required placeholders; it cannot recover VINs discarded before
persistence. P6 must not be called complete and normalized reads must not cut over
until the versioned `vehicles[]` parser, web, and Telegram contract in section 5 ships.

Phase 1 preserves the current org-wide external Order ID namespace with one active
`(orgId, externalOrderId)` row. Broadening or narrowing that namespace is a later
owner-approved contract migration, not an implicit writer change.

## Decision summary

1. **`Order` and `Load` must become distinct.** The current application uses one `Load` row for both concepts, but the accepted P6 requirement says one broker Order ID and one customer price can be split into multiple driver Loads. The current schema is evidence of the gap, not evidence that the concepts are identical.
2. **An `Order` is the commercial aggregate; a `Load` is an operational assignment.** An Order owns the external Order ID, broker/customer agreement, rate confirmation, agreed route, vehicles, invoice/AR/QBO lifecycle, and exact customer total. A Load belongs to one Order and owns one driver's dispatch, actual dates/status, check-ins, and settlement claim.
3. **A `Vehicle` belongs to an Order and is assigned to at most one active Load.** This permits one Order's vehicles to be grouped on one Load or split across drivers without copying identity data. The active vehicle count is derived, never independently edited.
4. **Commercial money moves to Order scope; driver money remains Load-scoped.** Existing one-Load Orders preserve every cent exactly. A split Order cannot be enabled until the owner approves an explicit cents-allocation workflow whose allocations sum exactly to the Order total.
5. **Roll out additively.** Add schema, deploy a compatibility writer, run an idempotent catch-up backfill, prove zero drift, then enable reads and split workflows. Vehicle-specific inspections ship only after old load-scoped readers have a safe compatibility baseline.

## 1. Proof that Order is distinct from Load

### What the current system does

Today there is no `Order` or `Vehicle` model. `Load` is the single aggregate used by:

| Workflow | Current ownership |
| --- | --- |
| External identity | `Load.loadNumber` is the broker's Order ID and is unique by `(orgId, loadNumber)`. |
| Dispatch | Driver, status, pickup/delivery dates, delay, board position, lane, and check-ins are on or below `Load`. |
| Billing / AR | `Financials.loadId` is unique, so one Load owns one customer total, invoice state, payment, and QBO state. |
| Invoice | The invoice reader builds one line and total from one Load's `Financials.grossRate`. |
| Settlement | Driver statements collect delivered Loads and pay each Load's `Financials.driverPay`. |
| Documents / OCR | Rate confirmations and extracted VIN/gross facts point to one Load. |
| Inspection / BOL | The active-inspection uniqueness and readers assume one inspection per Load. |

That proves the implementation currently conflates the concepts. It does not settle the domain question.

### Product evidence that the lifecycles diverge

`docs/feedback/TESTER_FEEDBACK_2026-07.md` is explicit:

- multiple Load entries share one Order ID;
- those split Loads share one Order and one total customer price;
- split Loads can be assigned to different drivers;
- duplicate-with-same-order is a P6 workflow;
- the present `(orgId, loadNumber)` uniqueness prevents it and an Order entity is required.

The existing duplicate helper clears `loadNumber`, which is appropriate for a simple copy but cannot express “another operational Load for this same Order.” The Ship.Cars terminology note says to keep BillingClerk's user-facing words; it is not evidence against a separate domain entity.

### P6 conclusion

The required relationship is:

```text
Order (commercial agreement, customer total, AR)
  ├── Vehicle 1..N
  └── Load 1..N (driver/dispatch/settlement)
        └── assigned Vehicles 1..N
```

For the normal case, one Order has one Load and every Vehicle is assigned to it. A split creates another Load under the same Order and moves a chosen subset of still-editable Vehicles to that Load. It does not duplicate the Order, rate, VINs, or invoice.

## 2. Domain contract proposed for approval

The names below are conceptual. Exact Prisma and SQL are a later, separately reviewed migration deliverable.

### Order — commercial aggregate

Order owns:

- tenant identity (`id`, `orgId`);
- external/broker Order ID, currently `Load.loadNumber`;
- customer/broker and rate-confirmation identity;
- agreed origin, destination, dates, contacts, and commercial instructions;
- the ordered Vehicle collection;
- customer gross, invoice, receivable, paid amount/date, QBO invoice/payment state, and AR history;
- created/updated timestamps and actor-aware audit events.

The Order ID is non-unique across Load rows because Loads no longer own it. P6 proposes one active Order row per `(orgId, externalOrderId)` when the ID is non-null, preserving today's org-wide namespace assumption. If brokers can reuse the same ID, the owner must instead approve `(orgId, customerId, externalOrderId)` before schema design.

### Load — operational aggregate

The existing Load becomes one operational movement under an Order. It owns:

- `orderId` and a stable split/display sequence;
- driver assignment, board position, delay, dispatch status, check-ins, and actual pickup/delivery execution;
- operational notes and exceptions that may diverge between split Loads;
- its assigned Vehicle subset;
- Load-scoped driver compensation, allocated revenue for profitability, and settlement claim/history.

During expansion, existing commercial fields remain on Load as compatibility columns. The final canonical owner of customer/order/rate-con facts is Order. Removing compatibility fields is a separate contract migration and approval.

### Vehicle — identity and cargo

Vehicle belongs to Order and may be unassigned while the Order is a draft. Before a Load can leave draft/unassigned planning state, all its selected Vehicles must be assigned to it and belong to the same Order.

| Field | Meaning |
| --- | --- |
| `id`, `orgId`, `orderId` | Tenant-safe Vehicle identity and commercial parent. |
| `assignedLoadId` | Nullable during planning; otherwise the one active operational Load. |
| `position` | Stable 1-based position within the Order, not an editable count. |
| `vehicleInfo` | Existing free-text year/make/model description. |
| `rawVin` | Exact observed/imported text for provenance, including invalid legacy text. |
| `normalizedVin` | Nullable canonical VIN used for exact matching: trimmed uppercase `[A-HJ-NPR-Z0-9]{17}`. Invalid or partial input remains only in `rawVin`. |
| `vehicleType`, `vehicleColor`, `vehicleWeight`, `vehicleDimensions`, `vehicleLotNumber` | The remaining existing flat facts, without changing their meaning. |
| `source` | Comment-documented union: `legacy-flat`, `legacy-count-placeholder`, `manual`, or `ocr`. |
| `needsReview` | Vehicle-grain uncertainty, including count-only placeholders and invalid VINs. |
| `voidedAt`, `voidReason`, `supersededByVehicleId` | Evidence-preserving correction path after physical deletion is no longer safe. |
| timestamps | Record chronology; not a substitute for `AuditLog`. |

There are seven legacy non-count detail fields: `vehicleInfo`, `vin`, type, color, weight, dimensions, and lot number.

### Vehicle count and mutation invariants

- Order vehicle count is its non-voided Vehicle rows.
- Load vehicle count is its non-voided Vehicles assigned to that Load.
- No writable `vehicleCount` remains after contract; during compatibility it mirrors the assigned Load count only.
- `CHECK(position BETWEEN 1 AND 12)` plus an active-row uniqueness rule bounds an Order to twelve positions.
- Active `(orgId, orderId, position)` is unique.
- Valid `normalizedVin` is partial-unique within an active Order, enforced in the database to close concurrent duplicate races.
- Add/delete/reorder/assign/split locks the parent Order row (`SELECT ... FOR UPDATE`) and runs atomically. Positions are contiguous after commit and are renumbered in the same transaction.
- A Load cannot enter an executable dispatch state with zero assigned Vehicles. This is enforced server-side, not only by a disabled control.
- Load + Order + Vehicle creation is atomic. A financial row participates only when legitimate money exists; absence must remain absence rather than manufactured zeroes.

Draft Vehicles with no inspection, signed evidence, invoice dependency, or settlement history may be physically removed. Otherwise deletion and reassignment are restricted: corrections void/supersede the Vehicle with actor, reason, and before/after audit while preserving evidence.

### Tenant and relational integrity

Every new tenant table requires `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, the house `tenant_isolation` policy, `withOrg`, and explicit `orgId` predicates.

RLS on a child row does not prove that its parent belongs to the same tenant. The migration design must include matching composite unique keys and database foreign keys that enforce:

- Load `(orgId, orderId) → Order(orgId, id)`;
- Vehicle `(orgId, orderId) → Order(orgId, id)`;
- Vehicle `(orgId, orderId, assignedLoadId) → Load(orgId, orderId, id)` when assigned;
- every Order-financial and Load-compensation row to its same-org parent;
- inspection ownership to the same-org Load and Vehicle assignment.

Direct SQL tests under `rls_app` must prove cross-org inserts/updates fail at the database, not merely return an application 404.

## 3. Money ownership and exact cents conservation

### Why the current shape cannot survive a split unchanged

Today `Financials` mixes two different lifecycles:

- customer AR: gross, invoice number/status, due date, paid amount/date, QBO state;
- driver economics: driver pay, net profit, and the Load's settlement eligibility.

That works only because one commercial order equals one operational Load. The accepted P6 requirement says one customer total may span multiple driver Loads. Copying the existing `Financials` row to every split would multiply the invoice; keeping it on one arbitrary Load would make the other Loads financially ownerless.

### Proposed ownership

- **Order financials:** the one authoritative `grossRate`, invoice/AR/payment/QBO lifecycle, and customer balance for the whole Order.
- **Load compensation:** explicit `allocatedGrossCents`, `driverPayCents`, derived `netProfitCents`, and settlement ownership for one operational Load.
- Customer invoice and QBO customer invoice are one per Order. They may display several Load/Vehicle sub-lines, but their integer-cent line amounts must sum to the single stored Order gross.
- Driver statements remain per delivered Load and pay only that Load's stored driver pay.
- AR, reconciliation, dunning, short-pay, and payment history move to Order financials. Matching a Load number or any child VIN resolves the owning Order before money is booked.

### Required conservation rules

For a confirmed split:

```text
sum(active Load allocatedGrossCents) = Order grossRateCents
Load netProfitCents = Load allocatedGrossCents - Load driverPayCents
sum(Load netProfitCents) = Order grossRateCents - sum(Load driverPayCents)
```

All values are integer cents. `src/lib/money.ts` remains the only formula authority; no route, component, agent, or migration reimplements rounding or settlement math. Confirmation serializes on the Order and validates conservation atomically. The exact-sum invariant must also receive a database-level deferred enforcement design or a confirmed/draft state that prevents invoice/settlement while allocations are incomplete.

### Owner decision required before schema

P6 recommends **explicit reviewed allocation**: when a user splits an Order, they must confirm each Load's allocated customer gross and driver pay. The UI may suggest an equal-per-Vehicle allocation using `splitCents` with the final stable Vehicle position absorbing the remainder, but it may not silently persist that guess. Rate confirmations often price unlike vehicles differently.

The owner must approve that policy or choose another deterministic policy. No split workflow, Order-financial migration, invoice change, or settlement change is authorized until this decision is recorded.

For every legacy one-Load Order, backfill is lossless: Order gross equals existing gross, the one Load allocation equals that same gross, and driver pay/net profit copy exactly.

## 4. Backfill and already-lost Vehicle data

### Live preflight — completed with explicit approval

The production Neon branch was measured read-only before migration and again after
Phase 1 on 2026-07-16. The current observation is:

- 1,361 Loads and Financials rows; 1,357 Loads declare one Vehicle and four declare two;
- two of the four multi-Vehicle Loads contain one legacy VIN, so their unknown second Vehicle must remain an honest placeholder;
- 41 Loads have no Vehicle details; none have an invalid count, an invalid/partial VIN, or an active multi-Vehicle inspection;
- zero negative/nonconserving money rows and zero measured tenant-parent mismatches;
- `neondb_owner` has `BYPASSRLS`, `rls_app` does not, and per-org runtime totals match owner totals;
- Phase 1 is migration 39 and has four new tables, four forced-RLS tables, four tenant policies, eight composite tenant FKs, and ten invariant checks;
- the new tables remain empty and all 1,361 `Load.orderId` values remain null until the Phase 2 cutover.

The reusable preflight must continue to measure:

- counts grouped by `vehicleCount`, including `<= 0` and `> 12`;
- multi-vehicle rows grouped by which of the seven detail fields are present;
- invalid/partial/case-variant VINs and within-Load normalized duplicates;
- Loads with no Vehicle detail;
- active/historical inspections on multi-vehicle Loads;
- existing org/parent mismatches in Load, Financials, Inspection, and Document relations;
- rows whose financial values violate current money invariants.

Any `vehicleCount <= 0`, `vehicleCount > 12`, cross-tenant mismatch, or irreconcilable money row blocks the migration until an owner-approved repair is documented. Do not truncate, clamp, coerce to zero, or invent facts.

### One-to-one Order/Load backfill

The existing uniqueness constraint means historical rows cannot already represent the new same-Order split. Therefore each existing Load initially becomes:

1. one new Order with its external ID/customer/commercial facts;
2. the same operational Load linked to that Order;
3. Order financials copied from the customer-AR portion of its existing Financials, if present;
4. one Load-compensation row copying its gross allocation, driver pay, and net profit exactly, if present.

Do not merge historical Loads merely because loose text looks similar. Future shared-Order Loads are created through an explicit split/same-Order workflow.

### Vehicle backfill

For a valid legacy count `N = max(vehicleCount, 1)`:

1. Create position 1 and copy the seven detail fields exactly into their raw/provenance fields.
2. Set `normalizedVin` only when the copied VIN normalizes to a valid full VIN; otherwise leave it null and set `needsReview=true`.
3. If all position-1 details are absent, use source `legacy-count-placeholder` and `needsReview=true`; otherwise source is `legacy-flat`.
4. Create positions 2 through N with null details, source `legacy-count-placeholder`, and `needsReview=true`.
5. Assign all created Vehicles to the one backfilled Load.
6. Never copy one known VIN or description into the unknown positions.

The repeatable catch-up must prove per legacy Load:

- exactly N active Vehicle rows;
- position 1 preserves the seven source values, with raw VIN preserved separately from canonical VIN;
- placeholders contain no fabricated identity;
- Order/Load/Vehicle org IDs agree;
- financial copies conserve cents exactly;
- running again creates no duplicates and changes no audited result.

Backfill executes with a verified BYPASSRLS migration role or an explicit, tested per-org GUC strategy. Enabling `FORCE RLS` before a bare backfill can make it observe zero Loads. Validate counts as both migration owner and `rls_app` afterward.

## 5. OCR, web, Telegram, and verification contract

The rate-con parser currently returns one VIN and a separate count. Its additive versioned output becomes:

- singular Order facts: external ID, customer, agreed route/dates, total gross, payment terms;
- ordered `vehicles[]` with the seven Vehicle detail fields;
- optional `declaredVehicleCount` as extraction evidence, never a second persistence truth;
- versioned `vinResults[]` plus conservative legacy aggregate `vinConfirmed` during transition.

Normalization rules:

1. Persist every supported parsed Vehicle row.
2. If declared count N exceeds M detail rows, append N-M review-required placeholders.
3. If details exceed the declared count, preserve the detail rows and require review; never truncate silently.
4. Reject inputs over twelve at the trust boundary.
5. Accept old flat parser snapshots and normalize them to one detailed row plus placeholders until all producers/readers deploy.
6. The default create-from-rate-con path creates one Order, one initial Load, and assigns all parsed Vehicles to it atomically.

`Document.parsedData` remains an immutable extraction snapshot. Readers discriminate the version. Old snapshots with one `vinConfirmed` remain readable; new snapshots add sorted per-VIN results while maintaining an aggregate false/unknown whenever any claimed VIN/count is unresolved.

Verification compares canonical VIN multisets plus declared/detail counts—not set equality alone, which loses multiplicity and VIN-less placeholders. Findings identify the Vehicle or missing position. Keep one aggregate VIN verification card per Order unless a later approved schema explicitly changes the uniqueness key; fingerprints sort normalized facts so retries are stable.

Web and Telegram use the same pure normalizer and shared governed creation service. Vehicle confirmation clears only the rows actually resolved and cannot clear aggregate review while any placeholder, invalid VIN, count mismatch, or money mismatch remains.

## 6. Inspection / BOL evidence

One unidentified inspection cannot safely represent several Vehicles.

### Target behavior

- New inspection creation requires a non-voided Vehicle assigned to the same org and Load.
- One active inspection is allowed per Vehicle; legacy unassigned inspection rows remain explicitly Load-level.
- TMA and public inspection views name the selected Vehicle.
- Pickup/delivery damage, photos, odometer, keys, signatures, diagrams, and PDFs remain attached to that Vehicle's inspection.
- Signed evidence prevents physical Vehicle deletion or reassignment. Corrections use void/supersede and AuditLog; evidence is never cascaded or silently relabeled.
- Inspection foreign keys use `onDelete: Restrict` for Vehicle evidence.

### Compatibility sequence

Before multiple inspections can exist, ship a baseline in which every old reader and mutation explicitly selects `vehicleId = null` for legacy behavior. This includes `src/lib/inspection.ts`, the general inspections route, TMA routes, hooks/components, send route, index/read helpers, and PDF builders.

Only after that baseline is the minimum rollback target may a migration:

- add nullable Vehicle ownership and composite same-tenant/same-Load FKs;
- create one partial active unique index for non-null Vehicle IDs and one for null legacy Load IDs;
- validate the new indexes/FKs and then drop the old one-active-per-Load index;
- change retry/idempotency keys from Load grain to Vehicle grain.

Once per-Vehicle evidence is enabled, rolling back below the compatibility baseline is forbidden: old code selects an arbitrary inspection by Load and can mutate the wrong legal record.

## 7. Production blast radius

The following assigns every direct production Vehicle-field reference found by repository search, plus Order/money/inspection owners that become affected by the new aggregate. Tests beside each owner migrate with it.

| Surface | Required P6 treatment |
| --- | --- |
| Schema, load reads, validation, creation: `prisma/schema.prisma`, `src/lib/validation.ts`, `src/lib/loads/create.ts`, `src/lib/loads/route-handlers.ts`, load API | Add Order/Vehicle shapes, governed transactions, compatibility projection, and RLS/composite-FK tests. Routes remain thin. |
| Load client/edit/duplicate: `use-loads.ts`, `load-drawer.tsx`, `load-review-alert.tsx`, `duplicate-load.ts`, `form-format.ts` | Expose Order + Vehicle arrays; distinguish simple copy from split/same-Order; invalidate every affected Order/Load/cockpit key. |
| Web/OCR ingestion: `load-review-form.tsx`, upload and load-document routes, `ai/parse-document.ts` | Versioned arrays, one shared normalizer, Order total review, placeholder review. |
| Dispatch: `dispatch-board.tsx`, `dispatch-board-kanban.tsx`, `dispatch-inline.tsx`, `dispatch-week-card.tsx` | Cards remain operational Loads; show assigned count/compact Vehicle summary; split moves selected Vehicles under one Order with server enforcement. |
| Cockpit: `cockpit-engine.ts` | Derive car counts; use Order gross and Load allocations without double-counting split Orders. |
| Invoice/AR/QBO: `invoice-read.ts`, `invoice-document.ts`, invoice component, `invoice.ts`, QBO invoice sync, billing/payment routes, AR agent/cron | Move customer lifecycle to Order; one exact Order invoice/payment; aggregate split Loads/Vehicle lines; update idempotency and reconciliation ownership. |
| Settlement/QBO Bill: `settlement.ts`, settlement models/routes, QBO Bill path | Continue one driver-pay line per operational Load; use approved Load compensation, never duplicate Order gross. |
| Inspection/BOL/TMA: `inspection.ts`, `inspection-read.ts`, `inspection-shared.ts`, `inspection-index.ts`, general/TMA inspection routes, `use-inspections.ts`, `load-inspections.tsx`, inspect/TMA components, send route, PDF | Ship compatibility baseline, then Vehicle-specific ownership and legal-evidence rules from section 6. |
| Reports: `report-fields.ts`, `report-run.ts` | Preserve saved keys during compatibility. Define Order-row financial reports and Load-row operational reports explicitly; joined VIN summaries are deterministic. No silent double-count of Order gross. |
| Telegram: `telegram/ingest.ts`, `notify-driver.ts`, `send-driver.ts`, document text helpers | Create arrays; driver messages show only that Load's assigned Vehicles; commercial notices use Order identity. |
| Local verification: `verification/verify-parse.ts`, `token-match.ts` | Versioned per-VIN results, legacy aggregate compatibility, multiset/count handling. |
| Verify agent: `verify-agent/checks.ts`, `run.ts`, `decide.ts`, cards/hooks | Resolve findings at Order/Vehicle grain; keep deterministic aggregate-card uniqueness unless approved otherwise. |
| Reconciliation: recon intake/run/shadow/match/reason/normalize/adjudication/adapters and `accuracy.ts` | Match external Order ID or any canonical child VIN to Order; fix VIN-only accuracy accounting; book money once at Order scope. |
| Pure display/frames: `vehicle-frames.tsx`, invoice/inspection display helpers | Consume client-safe Vehicle DTOs only. Shared formatters must live in a zero-server-import module to avoid C-8. |
| Scripts: `backfill-missing-loads.mjs`, `backfill-seaford-350.mjs`, `backfill-tier2-fields.mjs`, `import-loadboard.mjs`, `seed-smoke-p1.mjs` | Historical scripts are not migration authorities. Update only supported operational entry points; record others as pre-P6 snapshots. Never use `db push`. |

Implementation begins with fresh `rg` inventories for all `loadNumber`, Financials, invoice/QBO/AR, settlement, inspection, and Vehicle-field references. A review cannot rely on this snapshot after code moves.

Every Vehicle add/edit/assign/reorder/void, placeholder confirmation, inspection relink, Order split, and cents allocation emits actor/reason/before/after AuditLog in the same governed transaction.

## 8. Rollout and rollback

### Phase 0 — decisions and measurements

- Approve the domain, Vehicle assignment, correction, reporting, and money decisions below.
- With separate session approval, run the live preflight.
- Rehearse the proposed DDL/backfill against a production-shaped disposable Postgres database.

**Rollback:** none; read-only.

### Phase 1 — additive schema only

- Add Order, Vehicle, nullable Load→Order compatibility link, additive financial/compensation structures, and RLS/composite keys.
- Do not remove or redirect existing reads.
- Do not run the one-time backfill before a compatibility writer exists.

**Rollback:** prior application ignores the additive structures. A reviewed forward rollback migration may remove them only before any new writer is enabled.

### Phase 2 — compatibility writer, then catch-up

- Deploy one governed service used by web, Telegram, duplicate, OCR, and edits that writes old fields plus Order/Vehicle structures transactionally.
- During rolling deployment, use a temporary compatibility trigger or an explicit maintenance/cutover gate so an old instance cannot create an unmirrored Load.
- Run the idempotent catch-up backfill, then run it again at a cutoff and prove zero missing/drift.

**Rollback:** keep compatibility synchronization active and disable new Vehicle/split mutations. Do not roll back to an old writer after child-only facts have been accepted.

### Phase 3 — dual reads and shadow comparison

- Return Order/Vehicle DTOs while retaining old flat fields.
- Compare legacy and normalized count/primary values in non-user-facing diagnostics.
- Keep read selection behind a reversible gate.

**Rollback:** switch reads to legacy. New writes remain gated or synchronized so data does not drift.

### Phase 4 — Order money and split workflow

- Migrate invoice/AR/QBO ownership to Order and settlement ownership to Load compensation.
- Prove one-to-one legacy money parity first.
- Enable explicit reviewed split allocation only after exact-sum, concurrency, idempotency, and audit tests pass.
- Enable duplicate-with-same-order and selected-Vehicle assignment.

**Rollback:** split creation is disabled. Existing normalized records remain; rollback may target only the last build proven to understand Order money. Never replay one Order total as every Load's gross.

### Phase 5 — Vehicle-specific inspections

- First deploy the legacy-null compatibility baseline.
- Then add Vehicle ownership/indexes, migrate unambiguous single-Vehicle inspections, and enable per-Vehicle capture.
- Multi-Vehicle legacy inspections stay `vehicleId = null` unless evidence identifies one Vehicle unambiguously.

**Rollback:** return only to the compatibility baseline and disable new capture; never deploy older arbitrary-by-Load readers.

### Phase 6 — canonical reads and contract

- Move every blast-radius surface to the new aggregates.
- Stop compatibility writes only after a measured zero-drift window and repository/runtime proof of no old writer.
- Drop Load's commercial/flat Vehicle columns and obsolete Financials ownership only through a separate owner-approved migration after a reversible export/snapshot.

**Rollback:** before destructive cleanup, regenerate legacy mirrors and use the last compatible build. After cleanup, recovery requires a forward restore migration from Order/Vehicle data; that risk is why cleanup is a separate gate.

## 9. Verification gate for a future implementation

An approved implementation is not complete until it passes:

- unit tests for old/new parser snapshots, Vehicle normalization, invalid/raw VINs, placeholder/count mismatches, allocation suggestions, exact cents conservation, report summaries, and compatibility formatting;
- local-DB tests for RLS isolation, composite-FK cross-org rejection, bounded/unique positions, concurrent duplicate VIN/add/delete/reorder/split races, financial confirmation, and inspection partial uniqueness;
- migration rehearsal from a production-shaped snapshot, repeat/catch-up proof, and forward rollback rehearsal;
- e2e: parse a three-Vehicle rate-con, edit all Vehicles, split one Order across two drivers, verify exact Order invoice total, settle each Load once, reconcile by the second/third VIN, inspect each Vehicle separately, print BOLs, and run Order/Load reports without double-counting;
- old-build compatibility tests at every declared rollback floor;
- literal local gates: `npm run lint && npm run check:loc && npx tsc --noEmit && npx vitest run && npm run build`, including the literal `check-loc: OK` line;
- separately approved live counts as migration owner and `rls_app`;
- Opus-class adversarial review of migration, money, tenancy, concurrency, invoice/QBO idempotency, settlement, and legal evidence;
- deployed self-smoke of the complete real user journey.

## 10. Owner approvals required before implementation

1. Approve `Order 1→N Load`: Order is commercial/customer-facing; Load is driver/dispatch/settlement-facing.
2. Approve Vehicles belonging to Order with at most one active Load assignment, and all parsed Vehicles initially assigned to one Load.
3. Confirm external Order ID namespace: unique per org (current behavior) or per org + broker/customer.
4. Approve explicit reviewed per-Load gross/driver-pay allocation for splits; `splitCents` by Vehicle is a suggestion only, never an automatic booking.
5. Approve one invoice/AR/QBO lifecycle per Order and one compensation/settlement lifecycle per Load.
6. Approve placeholder backfill for already-lost multi-Vehicle facts, preserving invalid raw VINs without inventing identity.
7. Approve evidence-preserving Vehicle void/supersede behavior and the no-reassignment rule after inspection/signed evidence.
8. Approve Order-row financial reports versus Load-row operational reports; no report may repeat an Order total on every split Load.
9. Separately approve a live Neon preflight session before any migration is written.
