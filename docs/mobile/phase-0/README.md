# Phase 0 — Ground-Truth Baseline

Status: **complete for product-architecture entry**

Phase 0 does not certify the application as production-ready. It establishes
what the installed app actually does, which source layers provide each behavior,
and which capabilities are missing. Phase 1 may define the replacement product
architecture; feature expansion may not bypass the defects and gaps recorded
here.

## Measured environment

| Item | Measurement |
|---|---|
| Simulator | MyTrux Audit iPhone 17 |
| Runtime | iOS 26.5 |
| Simulator UDID | `97E1DE0A-797E-41A3-9545-A30F1FAF602B` |
| Installed bundle | `com.billingclerk.ios` |
| Build observed | Signed simulator app with embedded JavaScript bundle |
| Installed `.app` size | 115,964 KiB; simulator build, not App Store download size |
| Native executable | 40,569,488 bytes |
| Embedded JavaScript | 5,430,211 bytes |
| Resident memory | 37,056 KiB after the complete six-role census |
| Launch harness | 34.58 seconds for Maestro startup, app clear-state launch, first-content assertions, and screenshot; this is a regression-harness baseline, not pure app startup time |
| Apple launch events | Two launch-measurement events 472 ms apart; messages were privacy-redacted, so this is not treated as a first-content SLA |
| Route stability | Thirty top-level role surfaces plus load-detail and inspection entry/exit completed without an app crash |
| Memgraph | Capture failed to attach to the running Release process with a DYLD task-info error; no leak conclusion is made |

## Live tests

- `apps/mobile/.maestro/navigation-audit.yaml`
  - Passed load details, native Back, inspection Close, and all owner tabs.
- `apps/mobile/.maestro/phase-0-role-census-baseline.yaml`
  - Passed all five top-level surfaces for all six demo roles in a fresh arm64
    Release audit build.
  - Used the visible role-specific labels after every role change, proving that
    painted labels and native accessibility metadata now agree.
  - Generates thirty reproducible screenshots under `/private/tmp`.
- `apps/mobile/.maestro/phase-0-launch-baseline.yaml`
  - Passed clear-state launch to visible owner content.
- Maximum Dynamic Type
  - Failed visually: the Today header consumes multiple screens, its context
    truncates, and primary content is pushed below the persistent tab bar.

## Confirmed findings

1. All six roles use the same five screen implementations. Labels, fixture copy,
   and visible load scope change; the underlying products do not.
2. Owner, administrator, dispatcher, accountant, driver, and read-only Today
   screens share the same composition and metric grid.
3. The initial census found that dynamic native-tab labels repainted after a
   role switch while accessibility identifiers retained the owner labels.
   Remounting the native tab controller at the role boundary fixed the mismatch;
   the fresh Release census passed all role-specific labels.
4. Maximum Dynamic Type makes the first screen unusable.
5. The driver navigation hierarchy is now escapable: load detail has native
   Back and inspection has explicit Close.
6. The running app is a demo workspace. It does not exercise production
   authentication or mobile data APIs during the census.
7. Demo inspection marks queued evidence and damage as synced using generated
   remote identifiers and skips server field-save/sign calls.
8. The inspection UI presents eight exterior angles, but client and server
   signing policy requires only one photo.
9. Money, messaging/team, location, notifications, help, privacy, and offline
   queue surfaces visibly overstate their implemented behavior.
10. Repeated CFNetwork/BoringSSL error-level events occur after clear-state
    launches. The privacy-redacted simulator log does not identify the request,
    so no root-cause claim is made.

## Deliverables

- [Screen and route census](./SCREEN_ROUTE_CENSUS.md)
- [Fixture and control ledger](./FUNCTIONALITY_LEDGER.md)
- [API capability and gap matrix](./API_GAP_MATRIX.md)
- [Architecture disposition](./ARCHITECTURE_DISPOSITION.md)
- [Prioritized defect backlog](./DEFECT_BACKLOG.md)

## Exit-gate result

**Passed for Phase 1.** Every current route and visible control has been mapped
to an implementation, a no-op/demo behavior, or an explicit missing capability.
Unverified production-auth and physical-device paths are named work items rather
than assumed successes.

The pass authorizes product architecture and navigation design. It does not
authorize extracting a new component system or visually reskinning the current
shells before Phase 2 screen approval.
