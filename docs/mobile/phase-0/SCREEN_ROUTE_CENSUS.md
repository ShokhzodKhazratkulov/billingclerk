# Mobile Screen and Route Census

## Route graph

```text
/
└── /(tabs)
    ├── /today
    ├── /operations
    │   └── /load/[id]
    │       └── /inspection/[id]
    ├── /money
    ├── /team
    └── /more
```

`/load/[id]` is a root-stack push. `/inspection/[id]` is a full-screen modal.
Each tab owns a native stack even though it currently exposes only one index
screen.

## Screen census

| Route/surface | Roles | Live behavior | Data authority | Disposition |
|---|---|---|---|---|
| App gate: loading | All | Centered indeterminate activity indicator | Better Auth session plus bootstrap/load query state | Keep behavior; redesign and add timeout/diagnostics |
| App gate: sign in | All real users | Google social sign-in | Better Auth + SecureStore | Keep auth boundary; physical-device test required |
| App gate: error | All | Shows raw error message and Retry | Bootstrap/load query error | Refactor into actionable offline/auth/server states |
| `/` | All | Redirects to Today | Static router redirect | Keep |
| `/(tabs)/today` | All six | Role copy, one action, four metrics, two loads | Loads plus fixture-derived metrics and static role copy | Replace composition and data model |
| `/(tabs)/operations` | All six | Local search, four local filters, pull refresh, load cards | Mobile loads endpoint in real mode; fixtures in demo | Keep queue concept; redesign per role |
| `/(tabs)/money` | All six | Load-value summary and load-value rows; main action does nothing | Mobile loads only; no settlement/invoice/payment endpoint | Replace with role-specific earnings/billing/reporting products |
| `/(tabs)/team` | All six | Fixture roster, fixture conversations, or fixture approvals; main action does nothing | `demoTeam` and hard-coded conversation copy | Replace |
| `/(tabs)/more` | All six | Profile, demo role switch, static settings rows, real sign-out outside demo | Profile plus hard-coded device/settings status | Replace settings behavior; retain dev role switch outside production UI |
| `/load/[id]` | Any user with a visible load | Native Back, route and contact details, Maps, phone, inspection entry, instructions, money | Selected item from the already-loaded mobile list | Refactor into authoritative detail query and state-driven actions |
| `/inspection/[id]` | Capture UI for owner/admin/dispatcher/driver | Explicit Close, photos, damage codes, review, signatures, foreground sync | Local inspection repository; token plus legacy inspection APIs in real mode | Keep durable evidence concept; rebuild policy, outbox, damage capture, and API |

## Role-to-shell mapping

| Role | Tab 2 | Tab 3 | Tab 4 | Actual implementations |
|---|---|---|---|---|
| Owner | Dispatch | Money | Team | OperationsScreen, MoneyScreen, TeamScreen |
| Administrator | Operations | Money | Team | OperationsScreen, MoneyScreen, TeamScreen |
| Dispatcher | Dispatch | Rates | Drivers | OperationsScreen, MoneyScreen, TeamScreen |
| Accountant | Loads | Billing | Approvals | OperationsScreen, MoneyScreen, TeamScreen |
| Driver | My loads | Pay | Inbox | OperationsScreen, MoneyScreen, TeamScreen |
| Read-only | Loads | Reports | Activity | OperationsScreen, MoneyScreen, TeamScreen |

The names imply six products; the runtime proves three reused generic screens.

## Navigation findings

- Native tab destinations are stable.
- Load details are pushed and expose a native Back button.
- Inspection is a full-screen modal with explicit Close and a load-detail
  fallback destination.
- Inspection step labels are directly tappable, so users can enter review/sign
  out of order. Final signing still performs its own minimum checks.
- Missing-load recovery returns to the operations tab.
- No notification deep-link map, restoration contract, or unsaved-abandonment
  confirmation exists.
- Development role changes remount the native tab controller. A fresh Release
  census passed all role-specific visual/accessibility labels after each switch.

## Current navigation gate

The emergency navigation-trap and dynamic-tab accessibility defects are
repaired. Phase 1 remains incomplete until the role-specific route graphs,
deep links, restoration, modal semantics, and unsaved-work behavior are
implemented and tested.

## Phase 1 route migration

The Phase 0 graph above is the measured baseline. The active Phase 1 runtime
reduces the tab bar to honest implemented surfaces:

```text
/
└── /(tabs)
    ├── /today (Overview for read-only)
    ├── /loads
    │   └── /loads/[id]
    │       └── /inspection/[id]
    └── /more
```

`/load/[id]` is now a compatibility redirect to `/loads/[id]`. Money, Team, and
the generic Operations route are hidden pending their real workflows.
