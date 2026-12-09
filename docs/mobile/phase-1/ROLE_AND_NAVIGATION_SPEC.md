# Phase 1 — Role and Navigation Specification

Status: **complete for the executable Phase 1 boundary**

This specification replaces the idea that six roles can be served by relabeling
three generic screens. Roles may share domain components and object-detail
screens, but their top-level destinations must reflect different daily jobs.

## Current implementation boundary

The executable Phase 1 contract is intentionally smaller than the target
information architecture:

- Today (Overview for read-only)
- Loads
- More

The old generic Money, Team, and Operations aliases are hidden from Native Tabs.
They will not reappear under role-specific labels until the workflows named
below have real query/command owners. Current and target manifests are enforced
in `apps/mobile/src/navigation/role-navigation.ts`.

Canonical load navigation now uses `/loads/[id]`; the previous singular route is
a compatibility redirect. See
[Route and command ownership](./ROUTE_AND_COMMAND_OWNERSHIP.md).

## Role product models

### Owner

**Daily job:** identify the few business exceptions that require executive
attention without operating every load personally.

**Primary objects:** exception, load, receivable, settlement, team member.

**Decisions:** intervene, delegate, approve, escalate, monitor.

**Tabs:** Today · Dispatch · Money · Team · More

### Administrator

**Daily job:** keep the organization, permissions, drivers, documents, devices,
and operational policies healthy.

**Primary objects:** operational exception, compliance item, member, driver,
device, automation.

**Decisions:** resolve, configure, renew, suspend, grant, revoke.

**Tabs:** Today · Operations · Compliance · Team · More

### Dispatcher

**Daily job:** assign work, move active loads, communicate with drivers, and
resolve delays.

**Primary objects:** assignment, load, stop, driver, message, exception.

**Decisions:** assign, resequence, acknowledge, contact, reroute, escalate.

**Tabs:** Dispatch · Loads · Inbox · Drivers · More

### Accountant

**Daily job:** convert completed transportation into accurate invoices,
collections, and driver settlements.

**Primary objects:** invoice, payment, settlement, COD custody record, expense,
dispute.

**Decisions:** generate, match, send, remind, approve, dispute, reconcile.

**Tabs:** Billing · Payments · Settlements · Reports · More

### Driver

**Daily job:** understand the next required action, execute pickup-to-delivery,
preserve evidence, communicate exceptions, and verify earnings.

**Primary objects:** assignment, stop, vehicle, inspection, message, earning.

**Decisions:** acknowledge, arrive, capture, report, sign, complete, dispute.

**Tabs:** Today · Loads · Inbox · Earnings · More

### Read-only

**Daily job:** understand current performance and history without being offered
mutation affordances.

**Primary objects:** operational summary, load, report, audit event.

**Decisions:** filter, inspect, compare, export.

**Tabs:** Overview · Loads · Reports · Activity · More

## Navigation architecture

```text
Authenticated role gate
├── Owner native tabs
├── Administrator native tabs
├── Dispatcher native tabs
├── Accountant native tabs
├── Driver native tabs
└── Read-only native tabs

Canonical object routes
├── /loads/[loadId]
│   ├── /vehicles/[vehicleId]
│   ├── /documents
│   ├── /messages
│   └── /inspections/[phase]
├── /invoices/[invoiceId]
├── /payments/[paymentId]
├── /settlements/[settlementId]
├── /drivers/[driverId]
└── /exceptions/[exceptionId]
```

Top-level tabs are role-stable for the session. Canonical object routes are
shared and capability-gated. A deep link must never depend on which tab happened
to create the object.

## Presentation rules

| Interaction | Presentation | Exit behavior |
|---|---|---|
| Change top-level job | Native tab | Preserve each tab's stack |
| Open an object | Native stack push | Native Back and edge swipe |
| Start a focused transactional workflow | Native sheet when interruption is safe | Close/Cancel |
| Start inspection/camera/legal signature | Full-screen modal | Explicit Close; preserve saved evidence |
| Confirm destructive or irreversible command | Native alert/dialog | Cancel is default-safe |
| Open a transient choice | Native menu/sheet | System dismissal |

## Back, Close, and Cancel contract

- Every pushed route has native Back.
- Every modal has an explicit Close or Cancel action.
- Back returns to the exact prior list state, including tab, search, filters,
  scroll position, and selected date/board context.
- Closing inspection never deletes already persisted evidence.
- Leaving dirty editable work requires a discard confirmation.
- A deep-linked detail without history uses a role-authorized fallback
  destination, not an inert Back button.
- Completion dismisses to the authoritative updated object, not an assumed prior
  stack.

## Role switching

Production sessions do not switch roles in-place. Membership changes require a
fresh bootstrap and navigator reset. Development role preview may switch roles,
but it must remount the native tab navigator so painted labels and accessibility
metadata cannot diverge.

## Deep-link contract

Canonical examples:

```text
billingclerk://loads/{loadId}
billingclerk://loads/{loadId}/inspection/{pickup|delivery}
billingclerk://messages/{threadId}
billingclerk://settlements/{settlementId}
billingclerk://invoices/{invoiceId}
```

For every deep link:

1. Restore/authenticate the session.
2. Bootstrap organization and role.
3. Resolve the resource through a role- and tenant-scoped endpoint.
4. Show the canonical route only after authorization succeeds.
5. Use an explicit not-found/forbidden/retry state.
6. Fall back to the role's safe root when the route cannot be restored.

Notification payloads contain opaque resource identifiers and event types, not
storage keys, money calculations, or client-trusted authorization state.

## Restoration contract

Persist:

- Selected top-level tab per role
- Non-sensitive list filters and search
- Board/date context
- Draft identifiers
- Local inspection session key and upload state

Do not persist:

- Decrypted credentials
- Inspection bearer tokens beyond their required secure lifecycle
- Server permission decisions
- Stale money totals as authoritative values
- A modal stack whose underlying resource is no longer authorized

After relaunch, restore the shell first, refresh authorization/data, and then
restore the object route only if it remains valid.

## Low-fidelity critical flows

### Driver assignment to pickup inspection

```text
Today
→ Next assignment
→ Load details
→ Acknowledge
→ Navigate
→ Arrive at pickup
→ Select/scan vehicle
→ Pickup inspection
→ Review
→ Sign
→ Updated load details
```

### Driver delivery and POD

```text
Today
→ In-transit load
→ Navigate to delivery
→ Arrive
→ Delivery inspection
→ Damage comparison
→ Consignee signature
→ POD/eBOL confirmation
→ Earnings pending
```

### Dispatcher assignment and exception

```text
Dispatch
→ Unassigned load
→ Driver/capacity choice
→ Confirm assignment
→ Driver acknowledgement
→ Delay alert
→ Message driver
→ Resolve/reassign/escalate
→ Board convergence
```

### Accountant load to collection

```text
Billing
→ Completed load ready to invoice
→ Evidence review
→ Generate invoice
→ Send
→ Receivable aging
→ Match payment
→ Reconcile
```

## Phase 1 exit gate

- Every role has an approved job model and stable top-level destinations.
- Every critical flow has a route sequence and server command owner.
- Every pushed and modal route has defined exit behavior.
- Deep-link and restoration rules are testable.
- Development role switching updates both visual and accessibility tab labels.
- No target destination is exposed in the running app before its underlying
  workflow exists.

### Current result

- Role job models and target manifests: complete.
- Critical-flow route/command ownership: complete as an explicit implemented vs
  missing ledger.
- Dynamic development role switching: Release live-verified for all six roles.
- Unsupported destinations hidden: Release live-verified.
- Read-only tab and native title both use `Overview`: Release live-verified.
- Canonical `billingclerk://loads/load-001` cold launch: Release live-verified.
- Legacy `billingclerk://load/load-001` redirect: Release live-verified.
- Both cold-link paths resolve BC-10482 and expose an accessible `Back to Loads`
  fallback that returns to the Loads root.
- In-app load pushes retain native Back and edge-swipe behavior; inspection
  retains explicit Close.
- Target journeys remain route/command contracts until their server boundaries
  exist; no placeholder destination is exposed to simulate completion.

Reproducible live contracts:

- `apps/mobile/.maestro/phase-1-navigation-contract.yaml`
- `apps/mobile/.maestro/navigation-audit.yaml`
- `apps/mobile/.maestro/phase-1-canonical-deep-link.yaml`
- `apps/mobile/.maestro/phase-1-legacy-deep-link.yaml`
