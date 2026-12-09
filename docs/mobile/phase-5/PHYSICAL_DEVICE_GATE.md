# Phase 5 — Physical-iPhone Offline and Trip Execution Gate

Status: **OPEN — no passing Trip run is recorded.**

This is the last physical-device exit gate. Simulator fault injection proves the
client state machines, and the staging proofs exercise the real server and database,
but neither can prove the real camera, GPS permission, airplane mode, iOS process
termination, APNs delivery, or a signed app reconnecting to production.

The gate has two mandatory lanes:

1. **Direct Load integrity** protects the pre-Trip driver workflow.
2. **Trip execution** proves the new execution owner end to end.

A pass in one lane never substitutes for the other. In particular, the historical
Direct Load script is not evidence that Trip-scoped inspection, COD, commands, route
state, or notification deep links work on a physical iPhone.

## Preconditions — do not start until every item passes

1. The current production deployment contains the advisory-lock fix. Vercel runtime
   errors for that deployment contain zero `Failed to deserialize column of type
   'void'` occurrences.
2. `xcrun xctrace list devices` lists the target **physical iPhone**, not only a
   simulator, and Developer Mode is enabled.
3. From `apps/mobile`, `npm run build:ios:device-release` completes. Install that exact
   verified release-testing `Haulspan.app` at the path printed by the command; never
   hand-patch or substitute a development-signed app. Record the build number,
   source-provenance digest, device model, iOS version, and installation time.
4. Sign in as one real driver in the isolated `org_trip_pilot` organization. Do not use
   JKX / `org_default` freight.
5. Prepare three disposable, clearly named sample subjects in `org_trip_pilot`:
   - one Direct Load with pickup inspection open;
   - one Ready Trip assigned to the same driver, with at least two loads, two pickup
     stops, two delivery stops, located stops, assigned truck/trailer, and known trailer
     capacity. One Trip child Load must have **two active vehicles and COD due at its
     final delivery**;
   - one separate Released Trip with at least two future stops for amendment notification
     and stale-plan recovery proof.
6. The Ready Trip appears in the driver's `/api/mobile/v1/work` snapshot before airplane mode,
   its road route is visible once online, and the office records the starting Trip id,
   version, stop ids, movement ids, child Load ids, and expected COD cents.
7. The build has the production push entitlement and the device has a current registered
   token. P-5 is closed; polling is not accepted as proof of the APNs portions below.

Use sample data only. Record every identifier before the run so post-run database checks
cannot accidentally inspect another organization's work.

## Lane 1 — Direct Load camera and offline integrity

### A. Capture offline

1. Open the Direct Load's pickup inspection. Turn Airplane Mode on and wait for cellular
   and Wi-Fi indicators to clear.
2. Capture all eight checklist angles with the **real camera**, add one damage mark, fill
   the odometer, and collect both signatures.
3. Pass condition: every item lands immediately with queued state, the offline banner
   names the workspace, and nothing claims to be synced.

### B. Terminate with queued work and relaunch offline

1. Still offline, swipe the app away and cold-launch it.
2. Reopen the inspection.
3. Pass condition: every photo, damage mark, field, and signature is present with the
   exact counts from Part A and remains queued.

### C. Reconnect and converge

1. Turn Airplane Mode off and foreground the app.
2. Pass condition: independent queue items drain, the inspection reaches signed/synced,
   and the Direct workflow advances without a failed or duplicated item.
3. On web/database, prove one inspection, eight pickup photos, one damage record, one
   signature set, and one command per stable request id.

### D. Interrupt one reconnect

1. Queue one new delivery-phase photo or note offline.
2. Reconnect and kill the app immediately after sync starts. Relaunch online.
3. Pass condition: the same item lands exactly once. Two rows or zero rows fails the gate.

## Lane 2 — Native Trip execution

### E. Prove APNs and exact Trip deep links

1. With the app backgrounded, have the dispatcher release the sample Trip so the
   canonical Trip notification sender emits a `route: trip` payload.
2. Tap the notification. It must open the exact Trip, show native Back behavior, refresh
   to the notification's Trip version, and never expose another organization's Trip.
3. Terminate the app and repeat with an amendment notification for a second disposable
   Released Trip. A cold tap must open the exact Trip and refresh its authoritative
   version. A cancelled or otherwise stale target must render its retained safe state or
   refreshed current work, not a blank or guessed screen.
4. Record both the foreground/background and cold-launch observations. Polling, manual
   refresh, or typing a URL does not satisfy this part.

### F. Queue the beginning of a Trip offline

1. While online, open the sample Trip and its first stop; confirm road geometry, ordered
   stops, trailer capacity, and the exact next action.
2. Turn Airplane Mode on.
3. Queue **Acknowledge Trip**, **Start Trip**, and **Arrived** at the first stop. Location
   permission must be granted and the action must retain the real device timestamp and
   location with the stable request id.
4. For every pickup movement at that stop, open the Trip-scoped inspection, capture the
   required real-camera evidence and signatures, and queue pickup. Then queue stop
   departure.
5. Pass condition: the UI projects only the contiguous queued action chain, identifies
   the Trip and stop, and never exposes the child Loads as actionable Direct work.

### G. Cold-launch the queued Trip while still offline

1. Swipe the app away and cold-launch it without connectivity.
2. Pass conditions:
   - Today shows the assigned Trip and never says `Route clear`;
   - the exact current/next stop, vehicle tasks, queued count, and capacity state survive;
   - the route uses its validated cached geometry/pins or an explicit offline fallback;
   - every Trip command keeps its original request id, expected version, target, and
     dependency order;
   - all inspection evidence remains attached to the exact
     `tripId + stopId + movementId` scope.

### H. Reconnect, perform one process-kill replay, and prove exactly-once ordering

1. Turn connectivity on. As Trip sync begins, kill the app once; relaunch online and let
   every queue finish.
2. The required order is inspection evidence/signature → COD when applicable → movement
   command → stop departure. A Trip inspection must never emit the legacy Direct workflow
   confirmation.
3. Pass conditions on web/database:
   - one `TripCommand` row per stable request id and no collision;
   - Trip acknowledgement/start/arrival, each pickup movement, and departure each occur
     exactly once in order;
   - signed evidence retains the exact Trip/stop/movement/driver authority;
   - the child Load and movement states agree with the Trip snapshot;
   - no Direct `LoadWorkflow` command advanced the Trip-owned freight.

### I. Prove multi-VIN final-delivery COD semantics

1. Progress the sample Trip to the two-vehicle COD Load's delivery stop and mark arrival.
2. Complete signed delivery evidence for both vehicles.
3. Deliver the first vehicle. It must **not** request COD and must advance successfully.
4. The final remaining vehicle alone must offer **Report COD collection**. Record the
   expected and collected integer-cent amounts, then queue final delivery and departure.
   Run this portion offline and reconnect once so the durable COD predecessor is exercised.
5. Pass conditions:
   - the first movement is Delivered without a COD record;
   - exactly one COD collection exists and is scoped to the final movement and stop;
   - the final movement, child Load, and Trip advance only after that exact COD evidence;
   - no old Direct or other-Trip COD evidence satisfies custody;
   - the trailer onboard count returns to zero after the final stop.

### J. Prove stale-plan review rather than silent replay

Use a second disposable Released Trip or reset the sample before starting it.

1. Offline, queue **Acknowledge Trip** against version N.
2. While the phone remains offline, have dispatch amend a future stop so the authoritative
   Trip becomes version N+1.
3. Reconnect. The old intent must not silently execute against the changed plan. The app
   must show **Review updated Trip** and perform a fresh no-store work read.
4. Pass condition: the old generation and descendants remain superseded tombstones. A new
   request id is minted only if the exact action remains applicable; removed/reassigned
   work retires without replacement.

## Required evidence bundle

Capture and retain all of the following:

- device census, Developer Mode, signed-build verifier output, build number, source digest,
  device model, iOS version, driver, organization, Direct Load id, Trip id/version, stop and
  movement ids, and expected COD cents;
- screenshots of Direct queued state, Direct offline cold restore, and Direct synced state;
- screenshots of Trip Today before disconnect, Trip queued state, offline cold restore,
  multi-VIN first/final delivery states, COD prompt, stale-plan review, and final zero-onboard
  state;
- screenshots or screen recording of both APNs deep links, including cold launch;
- production query/export proving exact command, inspection scope, photo/signature, movement,
  COD-scope, tombstone/replacement, and final state cardinalities;
- Vercel logs for the run window with no custody, authorization, duplicate, or 5xx failure.

Any missing evidence, duplicate row, unscoped evidence, polling substituted for APNs, lost
offline item, silent stale replay, wrong organization, or optimistic success without a server
effect is a **FAIL**.

## Gate record

| Field | Result |
| --- | --- |
| Date / engineer / owner | Not run |
| Signed build / source digest | Not run |
| Physical device / iOS | Not run |
| Direct Load lane | Not run |
| Trip APNs lane | Not run |
| Trip offline execution lane | Not run |
| Multi-VIN COD lane | Not run |
| Stale-plan lane | Not run |
| Production cardinality query | Not run |
| Overall result | **OPEN** |

Only after every row passes: paste the evidence links here, update
`OFFLINE_INTEGRITY_CONTRACT.md` and the Trip plan's P-4 row, then enable any broader native
Trip write rollout. Preserve the disposable records until the evidence review is complete;
afterward archive them through governed product actions rather than deleting database rows.
