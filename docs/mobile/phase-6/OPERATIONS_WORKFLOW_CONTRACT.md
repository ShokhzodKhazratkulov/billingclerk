# Phase 6 — Operations Workflow Contract

## Status

**Complete. Exit gate passed 2026-07-31.** The native client and mobile API
cover dispatch/roster, durable messaging, device registration, availability,
structured exceptions, consent-bound location check-ins, deep links, and merged
load activity. The production migration is applied, the deployment is live, and
the owner ran and confirmed the two-device disconnect/reconnect convergence gate
on a physical iPhone against production.

## Measured baseline

Before Phase 6 work began:

- Native Loads read real tenant/role-scoped data but provided no operations
  mutations.
- Native Team and conversation content came from `domain/fixtures`.
- The native API surface had bootstrap, loads, driver workflow, inspection, and
  stop-feedback routes only.
- The server already owned audited, tenant-scoped rules for load assignment,
  driver status, delay transitions, and phone check-ins.
- Reassigning a load after a native workflow row existed could leave
  `Load.driverId` and `LoadWorkflow.driverId` describing different drivers.

## Slice 1 — Dispatch and roster

### Native behavior

- Owner, administrator, and dispatcher roles receive real Dispatch and
  Team/Drivers tabs.
- Dispatch is a virtualized live queue with assignment/reassignment, delay
  report/clear, and auditable phone check-in actions.
- Team/Drivers is a virtualized live roster showing active load count, vehicle
  capacity, and delay attention.
- Driver activation/deactivation uses the existing governed driver route.
- All successful mutations invalidate every affected mobile query key.
- No operations control has a demo-mode success path.

### Server behavior

- Assignment remains tenant- and role-scoped through `PATCH /api/loads`.
- Delay transitions remain server-enforced through `PATCH /api/tma/delay`.
- Phone check-ins remain tenant-scoped, assignment-gated, throttled, and
  audited through `POST /api/loads/checkins`.
- Driver status remains role- and tenant-scoped through `PUT /api/drivers`.
- Ordinary reassignment is rejected after the assigned driver has advanced the
  native workflow. An untouched `Assigned` workflow is atomically reconciled
  to the new driver; an unassignment removes that untouched workflow.

## Completed implementation slices

1. Load/driver-scoped conversations with an account- and tenant-isolated local
   outbox, stable request identity, retry, and permanent-failure visibility.
2. Installation registration, current-membership/role re-authorization before
   push delivery, and Inbox/Load deep-link restoration.
3. Explicit `Available`, `OnLoad`, and `OffDuty` driver availability, separate
   from employment status.
4. Driver-controlled, load-scoped location consent with auditable foreground
   check-ins and automatic closure on workflow completion.
5. Structured exception reporting, acknowledgement, resolution, and
   concurrency-safe status transitions.
6. Cross-device load activity merged from workflow commands, exceptions,
   messages, location sessions/check-ins, and audit events.
7. Assignment/workflow consistency rules that reject reassignment after work
   starts and reconcile untouched assignments atomically.

## Release constraints

- Continuous/background location tracking is intentionally deferred to Phase 8;
  Phase 6 records foreground check-ins only.
- Remote push is implemented but remains disabled in the personal-team iOS
  build because Apple personal development teams cannot provision Push
  Notifications. Polling and deep links remain functional; remote delivery
  requires the paid Apple Developer account and a provisioned Expo project.
- Phase 7 may not begin until the production migrations/API are deployed and
  the simulator/iPhone failure-recovery journey passes. **Both are now done**
  (migration `20260730010000_mobile_finance_phase7` applied, deploy live, gate
  passed 2026-07-31), so this constraint is discharged.

## Exit gate

A dispatcher assigns a real load on one device, the driver receives and
processes it on another, and both clients converge on the same state through
failures and reconnection.

**PASSED — 2026-07-31, owner-confirmed on a physical iPhone against production.**

Evidence, in two parts:

1. **Convergence, 2026-07-29.** Three independent observations on production
   data: a load created on web appeared on both mobile clients; an unassign on
   web propagated to mobile (the button flipped Reassign to Assign and "Log
   check-in" greyed out, correctly assignment-gated); a reassign propagated with
   Active 9 to 10 and Delivered 191 to 190.
2. **Failure and reconnection, 2026-07-31.** The owner ran
   `EXIT_GATE_SCRIPT.md` end to end in Airplane Mode and confirmed the gate.
   Per-part observations were not captured in this session; the script records
   what each part asserts.

Two constraints on how to read this pass:

- **Delivery was verified over polling, not remote push.** Push stays
  unprovisionable on a personal Apple development team, which the release
  constraints below already record as the current state. A pass on polling is
  legitimate for this contract, but it is not evidence that push works.
- **Only messages and inspection captures survive an offline period.** Reassign,
  Report issue, Delay, Check-in, driver status and workflow commands are plain
  requests that fail with a visible alert while offline; they do not queue and
  do not replay. The gate asks for convergence through failure, which those
  satisfy by failing honestly and leaving no phantom state. Durable dispatch
  actions are a Phase 8 question, not a Phase 6 gap.
