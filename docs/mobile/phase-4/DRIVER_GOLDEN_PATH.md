# Phase 4 — Driver Golden Path

## Gate status

The code and signed-Release simulator gate are complete. The formal Phase 4 exit
gate remains open until a real staging driver completes a real load against the
staging API and database on a physical iPhone.

## Implemented contract

The client and server share this ordered state machine:

| Command | From | To |
|---|---|---|
| Acknowledge assignment | Assigned | Acknowledged |
| Mark pickup arrival | Acknowledged | PickupArrived |
| Validate VIN | PickupArrived | VinVerified |
| Confirm pickup inspection | VinVerified | PickupInspected |
| Start transit | PickupInspected | InTransit |
| Mark delivery arrival | InTransit | DeliveryArrived |
| Confirm delivery inspection | DeliveryArrived | DeliveryInspected |
| Complete load | DeliveryInspected | Completed |

`src/lib/mobile/workflow-contract.ts` is zero-server-import shared code. The
native app derives its next required action from this contract; the API enforces
the same transition rather than trusting the painted client state.

## Server enforcement

- `POST /api/mobile/v1/loads/[id]/workflow` permits only an authenticated driver
  assigned to the tenant-scoped load.
- The route runs inside `withOrg`; the new workflow and command-ledger tables
  have forced RLS and tenant policies.
- An organization/request advisory lock serializes idempotency replays, and the
  assigned load row is locked before state or evidence is read.
- Reusing a request ID for the same load and command replays the original result.
  Reusing it for a different command or load is rejected.
- VIN validation normalizes and compares the observed 17-character VIN with the
  selected assigned vehicle. Multi-vehicle loads require explicit selection.
- Pickup and delivery transitions require the correct signatures plus every
  required slot: odometer, left, front, right, rear, top, keys, and VIN.
- Coarse load status changes use compare-and-set updates. Pickup inspection must
  precede transit; delivery evidence must precede completion.
- Every accepted command records actor, driver, device, app version, optional
  location, timestamps, state before/after, inspection identity, and integer-cent
  earnings at completion.
- The existing inspection document route assembles the signed eBOL/POD record.
  Mobile download, sharing, and distribution are not yet a Phase 4 surface.

## Native journey

The load detail screen exposes one next required action at a time. The journey
includes assignment acknowledgement, arrival, VIN validation, pickup and
delivery inspection, required evidence review, pickup consignor and driver
signatures, delivery consignee signature, transit, completion confirmation, and
recorded earnings.

Inspection media is copied into the app's Documents directory and represented in
the durable Expo SQLite manifest. The simulator never fabricates camera
evidence; it identifies the camera limitation and uses Apple's Photos picker.
Physical-iPhone camera capture remains a separate exit gate.

The guided rail now advances through the eight required evidence slots automatically.
Checklist progress and signature eligibility both require the same eight
evidence slots: odometer, left, front, right, rear, top, keys, and VIN.

## Signed Release evidence

Observed on 2026-07-27:

- Device: `MyTrux Audit iPhone 17`
- Runtime: iOS 26.5 Simulator
- Architecture/configuration: arm64 Release
- Signing: `Sign to Run Locally`
- Artifact:
  `/private/tmp/BillingClerkPhase3DerivedData/Build/Products/Release-iphonesimulator/BillingClerk.app`
- Setup: explicit `simctl uninstall` then `simctl install`; no reused app data
- Maintained flow: `apps/mobile/.maestro/phase-4-driver-workflow.yaml`
- Final assertions:
  - `WORKFLOW COMPLETE`
  - `Signed delivery evidence and earnings are recorded.`
- Durable files in the fresh container:
  - 8 pickup JPEGs
  - 8 delivery JPEGs
  - consignor signature PNG
  - driver signature PNG
  - consignee signature PNG

The final visual capture is
`phase-4-driver-workflow-complete.png` in the repository root.

## Automation controls

Maestro's `launchApp.clearState` was not used for the golden run. Live
measurement found Expo SQLite still attached to the deleted application
container during rapid iOS reset/reinstall, causing a false
`attempt to write a readonly database` failure. The authoritative setup performs
the uninstall and install before Maestro starts, then launches without clearing
state.

The iOS automation driver also reported the first post-inspection action tap as
completed without changing workflow state. Semantic and coordinate targeting,
native-back versus target dismissal, and card versus full-screen presentation
did not change that behavior; an immediate identical semantic press advanced.
The maintained flow retries only while the old action remains visible and then
asserts the required successor state. No user navigation was changed to satisfy
the runner.

## Automated rejection coverage

The focused server suite covers:

- the complete ordered path and integer-cent earnings;
- skipped transitions;
- idempotent replay and request-ID collision;
- assigned-driver scoping;
- VIN mismatch;
- missing required inspection photos;
- delivery without signed pickup;
- load-status concurrency conflicts;
- API role denial and failure response mapping;
- tenant RLS coverage for both new tables.

## Repository validation

Observed after the signed simulator run:

- `npx tsc --noEmit`: passed
- `npm run lint`: passed with zero errors and 27 pre-existing warnings
- `npm test`: 410 files passed, 2 skipped; 4,865 tests passed, 14 skipped
- `npm --prefix apps/mobile test`: 7 files and 21 tests passed
- `npm --prefix apps/mobile run typecheck`: passed
- `npm --prefix apps/mobile run lint`: passed
- `npx prisma validate`: passed
- `npx next build`: passed, including the mobile workflow API route
- `git diff --check`: passed

`npm run check:loc` remains red on three pre-existing tracked files that this
phase did not modify: `src/app/api/loads/route.ts` (616 lines),
`src/app/api/settlements/route.ts` (689 lines), and
`src/components/load-drawer.tsx` (610 lines). Their working-tree diffs are
empty; the existing LOC allowlist is below their current baseline. Phase 4 did
not expand or allowlist that unrelated debt. It is recorded as
`D-2026-0727-3` in `docs/DEFECT_LOG.md`.

The live database status query found 54 migrations and exactly one unapplied
migration: `20260726230000_mobile_driver_workflow`. No schema mutation was
performed during validation.

The paired physical device was also queried directly:

- Device: iPhone 14 Pro Max, iOS 26.4.2
- Pairing: paired
- Developer Mode: disabled
- DDI services: unavailable
- Developer tunnel: unavailable

That measured state prevents installation and physical-camera execution; it is
not counted as passing evidence.

## Remaining formal exit gates

1. Apply the migration through the approved staging migration pipeline.
2. Authenticate as a real staging driver and complete the journey against real
   staging records, storage, and API responses.
3. Prove direct API rejection of skipped steps, incomplete evidence,
   unauthorized access, replay collision, and concurrent state changes against
   PostgreSQL—not only mocked transaction clients.
4. Enable Developer Mode on the paired iPhone and repeat with the physical
   camera, permission denial/recovery, haptics, VoiceOver, and real location.
5. Exercise eBOL/POD rendering and delivery from the completed staging
   inspection.
6. Complete the termination, reconnection, duplicate-upload, authentication
   expiry, and storage-pressure matrix in Phase 5.
