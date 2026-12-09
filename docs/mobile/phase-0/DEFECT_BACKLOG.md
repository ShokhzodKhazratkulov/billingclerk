# Phase 0 Prioritized Mobile Defect Backlog

## P0 — Blocks foundation approval

| Defect | Evidence | Required phase/gate |
|---|---|---|
| Maximum Dynamic Type makes Today unusable | Live iOS 26.5 screenshot at `accessibility-extra-extra-extra-large` | Phase 2 screen approval and Phase 3 accessibility gate |
| Six roles are relabeled versions of three generic screens | Thirty-screen live census | Phase 1 role architecture |
| Primary Money and Team actions are no-ops | Source inventory plus live surfaces | Remove or implement before workflow gate |
| Today metrics and most Team content are fixtures | Production-screen imports from `domain/fixtures` | Remove before role workflow release |
| Driver inspection can sign with one photo despite eight-angle presentation | Shared capture rule and live inspection | Phase 4 server policy gate |

## Resolved before Phase 1 implementation

| Defect | Resolution evidence |
|---|---|
| Dynamic role tab labels retained stale accessibility names | The native tab controller now remounts at the development role boundary. A fresh arm64 Release build on iOS 26.5 passed the 30-screen/six-role Maestro census using `Operations`, `Rates`, `Drivers`, `Billing`, `Approvals`, `My loads`, `Pay`, `Inbox`, `Reports`, and `Activity`, followed by the independent Back/Close navigation audit. |

## P1 — Blocks complete driver product

| Defect/gap | Required outcome |
|---|---|
| No load acknowledgement, arrival, departure, or completion commands | Server state machine and idempotent mobile commands |
| No authoritative detail query | Fresh detail with version/conflict metadata |
| No VIN scan/verification lifecycle | Validated VIN workflow and mismatch handling |
| Damage is only an append-only code | Photo/panel placement, severity, notes, edit/remove |
| Demo sync fabricates remote identifiers | Explicit simulation labeling; no production-equivalent success claim |
| Foreground-only serialized sync | Transactional outbox, resumable uploads, relaunch recovery |
| Completed evidence cleanup is unused | Retention policy and verified cleanup after authoritative completion |
| Physical camera remains unverified | Real-iPhone capture, denial, termination, and upload tests |

## P2 — Blocks operations and finance products

| Defect/gap | Required outcome |
|---|---|
| Dispatcher Rates is a generic load-value snapshot | Real rate/dispatch decisions or remove the tab |
| Team, Inbox, Approvals, and Activity are fixtures | Role-specific APIs and screens |
| Location switch is permanently false | Consent-based trip lifecycle and permission recovery |
| Notification, queue, privacy, help, and legal rows do nothing | Functional destinations or removal |
| Driver Pay has no settlement detail | Real statements, acknowledgement, and dispute path |
| Money has no invoice/payment commands | Complete invoice-to-collection workflow |

## Measurement follow-ups

- Capture a symbolicated ETTrace launch profile once an instrumented exact build
  is available. The current host has no `ettrace` runner installed.
- Recapture a memgraph from a debuggable simulator build. The Release-process
  attach failed with a DYLD task-info error, so no leak claim is made.
- Capture real-auth network traffic and API responses in staging.
- Repeat the full census on the oldest supported physical iPhone.
