# Phase 5 — Offline Integrity Contract

## Gate status

Phase 5 started on 2026-07-27. This document is the implementation contract.
The signed-Release Simulator failure matrix passed on 2026-07-27, and the real
staging exactly-once evidence passed on 2026-08-05 (38/38, see below) — the
latter after catching and fixing a production-live advisory-lock defect that
had silently broken every idempotent mobile write since 2026-07-29. The one
remaining exit item is the two-lane physical-iPhone gate
(`PHYSICAL_DEVICE_GATE.md`): it preserves the original Direct Load camera/
airplane-mode proof and adds the Trip-specific APNs, offline execution,
multi-VIN COD, and stale-plan journey. It requires the fix deployed to
production and the paired device's Developer Mode enabled.

## Implementation checkpoint — 2026-07-27

Implemented and measured in the current Phase 5 slice:

- One SQLite-backed versioned document containing inspection sessions and their
  command outbox, with serialized atomic mutations and migration from the Phase
  4 session key.
- Durable, vehicle-scoped evidence and signature copies before local
  acknowledgement, with app-owned URIs rebased onto the current Documents
  container after an iOS upgrade.
- Ordered commands, stable mutation IDs, session-scoped interrupted-command
  recovery, single-flight runners, bounded retry backoff, authentication
  blocking/recovery, and independent evidence retries.
- Server replay identities and partial unique indexes for photo, damage, pickup
  signature, and delivery signature writes.
- User-scoped bootstrap/load snapshots that activate only for transport
  unavailability; live authorization and response-contract failures never fall
  back to old data.
- Consistent global offline-workspace identity plus load- and inspection-level
  queued, syncing, failed, blocked, and completed presentation.
- Signed Release install-over-install Simulator proof: iOS moved the app from
  one data-container UUID to another; the upgraded store retained 2/2 completed
  sessions, 18/18 evidence files, and 3/3 signatures, and rebased every manifest
  URI into the new container with zero stale prefixes.
- A compile-time-gated Release QA fault harness for offline transport, delayed
  responses, transient failures, authentication failure, token expiry, lost
  acknowledgement, and storage-write failure. The harness is inert unless
  `EXPO_PUBLIC_PHASE5_QA=true` was present when the JavaScript bundle was built.
- Durable authentication blocking tied to the exact failed Better Auth session
  identity. Foregrounding, manually syncing, terminating, and cold-relaunching
  under that same session cannot release a 401-blocked command; only a different
  authenticated session identity can.

Signed Release Simulator failure evidence:

- Completed a full inspection while disconnected and retained 8 photos, one
  signature, and 13 queued commands through termination and an offline cold
  relaunch.
- Terminated an upload while its durable state was `syncing`; SQLite retained
  attempt 1, cold relaunch recovered it to `queued`, and reconnect completed the
  same request ID on attempt 2.
- Simulated server acceptance followed by a lost acknowledgement. The identical
  request ID retried twice while the QA ledger recorded exactly one accepted
  logical effect.
- Expired an inspection token. The token mint completed once and the dependent
  upload completed on its second attempt.
- Returned 401 for an upload. The command stayed `blocked` with attempt 1 across
  manual sync, termination, and cold relaunch under the same session identity;
  a changed identity released and completed the same request ID on attempt 2.
- Injected a one-shot durable-store failure through the visible Photos capture
  path. The signed Release displayed the storage error, did not display the
  saved-success message, and did not offer the permission-only Settings action.
  The dedicated session remained at one evidence record and two commands, its
  evidence directory remained at one file, and the failed copied photo left no
  orphan.
- Revalidated the final installed store after the failure runs: all 32 app-owned
  evidence/signature URIs point to the current iOS data container and zero point
  to a stale container.
- The signed-Release Maestro authentication flow finds the warning, retained-work
  detail, and recovery action as independent accessibility elements and pins the
  singular status copy.

Still required for the exit gate:

- Run both mandatory lanes in the physical-iPhone script: Direct Load camera/
  offline integrity and Trip APNs/offline execution/multi-VIN COD/stale-plan
  recovery. Simulator evidence cannot close the device gate. Owner script:
  `docs/mobile/phase-5/PHYSICAL_DEVICE_GATE.md`. Precondition: the advisory-lock
  fix below is deployed to production first — the phone talks to prod, and
  prod's idempotent writes 500 without it.

## Staging exactly-once evidence — 2026-08-05

The staging half of the exit gate is COMPLETE. Environment: a Neon branch of
the production database (`phase5-offline-gate`, full data copy, all 63
migrations verified applied — the Phase 4 `mobile_driver_workflow` and Phase 5
`offline_idempotency` migrations included) served by the production build
locally (`next start`) connecting as the `rls_app` role with `RLS_ASSERT=1`,
so every request ran under the same row-level-security posture as production.
Runner: `scripts/phase5-staging-proof.mjs` (rerunnable; seeds two throwaway
tenants, drives the real HTTP surface with a real signed Better Auth driver
session, and SQL-verifies every claim over the owner connection).

**38/38 checks passed.** What was proven, against the deployed API and the
real database:

- The complete eight-command driver journey (`acknowledge` → `complete`)
  executed with one `LoadWorkflowCommand` ledger row per `requestId` — 8 rows,
  8 distinct ids, terminal state `Completed`, `Load` status `Delivered`.
- Duplicate photo, damage, pickup-signature, delivery-signature, workflow, and
  stop-feedback mutation ids each produced exactly one row and a
  `replayed: true` response; the second signature replay did not re-stamp
  `signedAt`.
- Same-id/different-payload collisions failed visibly (409) for photos
  (angle), damage (code), and workflow (command).
- Lost acknowledgement, three ways: response received but never read; socket
  destroyed the instant response headers arrived (server committed, ack
  provably lost); socket destroyed mid-flight before any response. In every
  variant the resend of the same mutation id converged on exactly one record.
- Token expiry mid-queue (forced via SQL): the expired token was refused, the
  re-mint returned the SAME inspection with a fresh token, and the queued
  mutation ids completed under the new token — 8 photos, 8 distinct ids, no
  loss and no duplicates.
- The signature evidence gate refused signing before all 8 angles (422), and
  a post-sign attempt with a new mutation id conflicted (409).
- A garbage session cookie got 401; a driver from another tenant got 404 on
  both the workflow command and the inspection mint for the victim load.
- `complete` booked `earningsCents` exactly once (88000¢ = the seeded
  `driverPay`), and its replay returned the identical amount from the ledger
  row rather than recomputing.

### The defect this gate caught (and why it had to exist)

The FIRST run of this proof failed wholesale: every workflow command 500'd.
Root cause: all twelve advisory-lock call sites issued
``$queryRaw`SELECT pg_advisory_xact_lock(...)` ``, and the Prisma
driver-adapter stack (queryCompiler + `@prisma/adapter-pg`, clientVersion
7.8.0) cannot deserialize the function's SQL `void` return — "Failed to
deserialize column of type 'void'". Production telemetry confirms this was
LIVE: Vercel runtime errors show `api.mobile.operations.inbox.POST` ×42 and
`api.mobile.devices.PUT` ×17 with exactly this message, from 2026-07-29 (the
deploy of #295) through 2026-08-03. No mocked unit test could see it, the
Playwright e2e suite never sent a `clientMutationId` (the field that gates
the lock branch), and the TMA clients never send one either — so the lock
layer's first-ever real-database execution was this staging gate. Fix:
`takeAdvisoryXactLock()` (`src/lib/advisory-lock.ts`) using `$executeRaw`,
applied to all sites, pinned by a source-tree scan test
(`src/lib/advisory-lock.test.ts`). The 38/38 run above is the post-fix run.
Note for the Phase 6 record: the disconnect/reconnect gate passed on
2026-07-31 while these routes were erroring underneath; its write-path
observations should be re-validated on a device once the fix is deployed.

Checkpoint verification:

- Mobile typecheck and lint pass; 47/47 mobile tests pass.
- The focused server inspection/idempotency suite passes 48/48 tests; the full
  repository suite passes 4,873 tests with 14 intentional skips.
- The direct non-deploying Next.js production build and signed iOS Simulator
  Release build pass with embedded JavaScript.
- The LOC ratchet has no Phase 5-owned violation. Its three remaining failures
  are the pre-existing baseline entries already recorded as D-2026-0727-3.

## Authority and invariants

The local SQLite-backed store is the authority for work the driver has completed
on the device but the server has not acknowledged. The remote API remains the
authority after acknowledgement.

1. A captured file is copied into the app Documents directory before it can be
   referenced by local state.
2. The evidence manifest row and its upload command are committed in one local
   store mutation.
3. Every remote side effect has a stable client mutation ID that survives retry,
   termination, relaunch, and authentication recovery.
4. A command is `done` only after its response is validated and the local
   acknowledgement is durably committed.
5. Work found in `syncing` after relaunch is treated as interrupted and returned
   to `queued`.
6. A server success followed by a lost acknowledgement may resend the same
   mutation ID; the server returns the original record instead of inserting a
   duplicate.
7. Evidence items retry independently. One failed photo never causes successful
   photos to be uploaded again under new identities.
8. Local files are retained through upload and signature. Cleanup is allowed
   only after the completed server state has been reconciled.
9. No offline path weakens tenant, assigned-driver, workflow-state, required
   evidence, or integer-cent server enforcement.
10. App-owned evidence manifests are portable across iOS data-container moves;
    every read resolves `inspection-evidence/` beneath the current Documents
    directory rather than trusting an obsolete absolute container UUID.

## Durable command states

| State | Meaning | Automatic behavior |
|---|---|---|
| `queued` | Safely stored; not currently executing | Eligible when dependencies and connectivity allow |
| `syncing` | Claimed by the current foreground runner | Recovered to `queued` after interruption |
| `retryable` | Transient transport, rate-limit, or server failure | Retry with bounded exponential backoff |
| `blocked` | Authentication, authorization, validation, or semantic conflict | Requires sign-in, refresh, or operator action |
| `done` | Validated server acknowledgement is durable locally | Never executes again |

## Ordered inspection synchronization

1. Mint or refresh the inspection token.
2. Upload each photo independently.
3. Upload each damage record independently.
4. Save the latest inspection fields.
5. Submit signatures with one stable signature command ID.
6. Confirm the Phase 4 workflow transition with one stable workflow request ID.
7. Re-fetch the load and reconcile the server state.

A later step is ineligible until every prerequisite is `done`. The outbox
retains the intended operation; UI state is derived from the store rather than
invented as a second source of truth.

## Conflict rules

- No connection, timeout, HTTP 429, or HTTP 5xx: `retryable`.
- HTTP 401: `blocked` with authentication recovery required.
- HTTP 403: `blocked`; never retry as another tenant or driver.
- HTTP 400/404/409/422: `blocked` unless the endpoint explicitly reconciles the
  stable mutation ID as an idempotent replay.
- A server workflow state ahead of the queued state requires a read/reconcile,
  not a blind local overwrite.
- A server workflow state behind the queued state keeps the ordered commands;
  it never skips a prerequisite to make the client appear current.
- Reusing one mutation ID for a different semantic payload is a collision and
  must fail visibly.

## Storage-pressure rule

If the durable file copy or the atomic manifest/outbox write fails, capture is
not reported as saved. A copied file whose local transaction fails is removed
immediately. Existing queued evidence is never deleted to make room silently.

## Exit evidence required

- Capture while disconnected.
- Terminate with queued work.
- Relaunch while still disconnected and prove every item remains.
- Reconnect and observe independent retries.
- Terminate after server success but before local acknowledgement.
- Replay the same photo, damage, signature, and workflow mutation IDs.
- Expire authentication and recover without losing the queue.
- Simulate storage write failure without painting success.
- Verify one remote record per local identity and no missing local evidence.
