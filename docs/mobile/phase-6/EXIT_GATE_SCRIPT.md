# Phase 6 — Exit gate device script

The gate: *"A dispatcher assigns a real load on one device, the driver receives
and processes it on another, and both clients converge on the same state through
failures and reconnection."*

Already proven (2026-07-29, three independent observations on production data):
web-originated create, unassign, and reassign all propagated to both mobile
clients. **Not** proven: a mutation originating ON a mobile client, and any
behaviour across a network failure. This script closes exactly those two.

## What actually survives an offline period

Read this before running, or Part C will look like a failure when it is the
designed behaviour.

| Action | Offline behaviour |
| --- | --- |
| Send a message (Inbox) | **Queues** on the iPhone, replays on reconnect with the same request id |
| Inspection capture | **Queues** on the iPhone |
| Reassign, Report issue, Delay, Check-in, Driver status, Workflow step | **Fails with a visible alert.** No queue, no replay |

Only the first two go through a durable outbox
(`src/offline/operations-outbox.ts`, `src/inspection/store.ts`). Everything else
is a plain request that fails honestly while offline. The contract does not
require durable dispatch actions — it requires that the two clients **converge**
after the failure, which means the failed action must leave no phantom state
behind on either side.

## Setup

- **Client A — dispatcher:** production web, signed in as owner/administrator.
- **Client B — driver:** the physical iPhone running the build under test.
  Simulator will not work for Parts B–D: its network cannot be cut without root
  (`simctl status_bar --wifiMode failed` is cosmetic only).
- **Subject:** a disposable test load, not a live In-Transit one. The mobile app
  has no load-creation UI, so create it on web. The 07-29 run used `102929test`
  (039 Auto Sales Inc, Lauderhill FL → Bethlehem PA, 2023 Toyota Camry).
- Both clients on the same org, same load visible on both before starting.

Record the load reference and the assigned driver before Step 1. Every later
step compares against that baseline.

---

## Part A — a mutation that ORIGINATES on the phone

Closes the "assigns on one device" half. Everything mutated so far came from web.

1. iPhone → **Dispatch** tab → find the test load.
2. Tap the load → command sheet → **Reassign** → pick a different driver.
3. Expect: the sheet closes, the row updates, no error alert.
4. **Web, without a manual refresh:** the load shows the new driver.

**Pass:** the change originated on the phone and appeared on web.
**Fail and stop:** the phone shows success but web still shows the old driver
after a refresh. That is an optimistic-UI lie — the class the gate exists to
catch.

---

## Part B — queue a message while offline

The only dispatch-side action with a durable queue, so this is the queue half of
the gate.

1. iPhone → **Inbox** → open the conversation for the test load.
2. **Airplane Mode ON.** Wait for the Wi-Fi symbol to clear.
3. Type a message with an obvious marker, e.g. `GATE-B <today's date>`. Send it.
4. Expect, on the Inbox screen:
   > `1 message is stored on this iPhone and will retry automatically.`
5. **Force-quit the app and relaunch it, still in Airplane Mode.** This is the
   step that proves durability rather than an in-memory array. On cold launch
   expect the workspace to render (not the splash, not an error) with the banner:
   > `Offline workspace · saved work will sync after reconnection`
6. Reopen Inbox. The pending-message notice must still say 1.

**Pass:** the message survived a cold launch while offline.
**Fail and stop:** the count resets to 0, or the app hangs on the splash, or an
error screen replaces the workspace.

---

## Part C — actions that cannot queue must fail honestly

Still in Airplane Mode, same load.

1. Dispatch → the test load → **Reassign** → pick any driver.
2. Expect: an **error alert**. Not a success toast, not a silent close.
3. Dismiss. The row must still show the ORIGINAL driver — no optimistic flip.
4. Repeat with **Report issue**: expect an error alert, and no new exception in
   the list.

**Pass:** both refused, visibly, and left the screen showing pre-attempt truth.
**Fail and stop:** either action reports success, or the row updates locally.
A local update here would desync the clients permanently — the request never
reached the server and nothing will ever replay it.

---

## Part D — reconnect and converge

1. **Airplane Mode OFF.** Leave the app foregrounded.
2. Within a few seconds, without any manual pull-to-refresh:
   - the offline banner clears;
   - the Inbox pending notice drops to 0;
   - the `GATE-B` message appears as sent.
3. **Web:** the `GATE-B` message is in the same conversation, **exactly once**.
4. **Web:** the driver assignment is whatever Part A set it to — Part C's failed
   reassign left no trace on either client.
5. Pull to refresh on the phone. Nothing changes. Both clients agree.

**Pass:** the queued message delivered exactly once, the failed actions left no
residue, and both clients show one state.
**Fail:** the message appears twice on web (request-id replay is broken), or the
message never delivers, or the two clients disagree about the driver.

---

## Evidence to record

For the gate to count as passed, capture:

- Load reference and the driver assigned at baseline.
- Part A: phone screenshot after reassign + web screenshot showing the same
  driver, no manual refresh between them.
- Part B: screenshot of the pending-message notice **after** the offline cold
  relaunch (this is the load-bearing one).
- Part C: screenshot of each error alert.
- Part D: web screenshot of the conversation showing `GATE-B` exactly once.

Then update the Status and Exit gate sections of
`OPERATIONS_WORKFLOW_CONTRACT.md` with the date and these observations, and note
explicitly that delivery was verified over **polling**, not remote push — push
stays unprovisionable on a personal Apple team, and the contract already records
that as the current release constraint.

Clean up the test load when done.

## Known limits this script does not cover

- **Remote push.** Not provisionable on a personal Apple development team.
  Delivery is polling plus deep links.
- **Durable dispatch actions.** Reassign and Report issue do not queue. Whether
  they should is a Phase 8 question; if they ever do, this script's Part C needs
  rewriting.
- **The 200-load ceiling.** `src/app/api/mobile/v1/loads/route.ts` takes 200
  ordered by `updatedAt desc`, with client-side search over that window. Pick a
  test load that is recently updated, or it will not be visible on the phone at
  all.
