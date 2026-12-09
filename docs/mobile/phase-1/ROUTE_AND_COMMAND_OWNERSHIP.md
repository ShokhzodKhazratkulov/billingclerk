# Phase 1 — Route and Command Ownership

Status: **complete for the executable Phase 1 boundary**

This document prevents a route label from becoming a substitute for an
implemented workflow. A destination may enter the running tab bar only when its
queries, commands, authorization, failure behavior, and return path have named
owners.

## Current executable route graph

```text
/
└── /(tabs)
    ├── /today (read-only role label: Overview)
    ├── /loads
    │   └── /loads/[id]
    │       └── /inspection/[id]
    └── /more

Legacy compatibility
└── /load/[id] → /loads/[id]
```

`money`, `team`, and the old generic `operations` route remain source-level
legacy modules but are hidden and cannot be selected through Native Tabs. They
are not current product destinations.

## Current route ownership

| Route | Query owner | Command owner | Authorization owner | Exit contract |
|---|---|---|---|---|
| `/today` | `GET /api/mobile/v1/loads` | None; the primary action opens a load derived from the current scoped response | `requireMobileContext` plus tenant/driver-scoped loads query | Tab root |
| `/loads` | `GET /api/mobile/v1/loads` | Refresh only | `requireMobileContext`, RLS, exact active-driver mapping | Tab root; filter/search remain local |
| `/loads/[id]` | Temporary: selected row from scoped load response | Maps/phone device handoff; inspection startup | Inherited scoped row; authoritative detail endpoint still required | Native Back/edge swipe; deep-link-safe Loads fallback |
| `/inspection/[id]` | Local durable repository plus inspection transport | Start, photo, damage, save, sign | `POST /api/mobile/v1/inspections` plus inspection-token endpoints | Explicit Close to canonical load route; saved evidence retained |
| `/more` | Bootstrap profile | Sign out; development-only role preview | Better Auth session/bootstrap | Tab root |

## Driver golden-path ownership

| Step | Target route | Server command/query owner | Current state |
|---|---|---|---|
| Authenticate | Auth gate | Better Auth social session | Implemented; physical-device proof pending |
| Receive assignment | Today/Loads | Scoped load query plus notification delivery | Load query implemented; notification delivery missing |
| Review load | `/loads/[id]` | Authoritative detail query with version metadata | Missing; temporary list-row detail |
| Acknowledge | Load detail | Idempotent acknowledgement command | Missing |
| Navigate | Load detail | Device Maps handoff | Implemented; device proof pending |
| Arrive/depart | Load detail | Server load state machine command | Missing |
| Select/scan VIN | Vehicle/inspection | VIN scan, validation, mismatch command | Missing |
| Start inspection | `/inspection/[id]` | `POST /api/mobile/v1/inspections` | Implemented |
| Capture evidence | Inspection | Existing token photo endpoint | Implemented foreground path |
| Record damage | Inspection | Existing token damage endpoint | Partial; no photo/panel lifecycle |
| Review requirements | Inspection | Server-owned required-evidence policy | Missing |
| Sign | Inspection | Existing token sign endpoint | Implemented against an unacceptable one-photo policy |
| eBOL/POD | Load/document route | Generate, retrieve, distribute commands | Missing |
| Complete delivery | Load detail | Idempotent completion transition | Missing |
| Verify earnings | Earnings | Settlement list/detail/dispute API | Missing; destination hidden |

## Operations ownership

| Journey | Required server owner | Current state |
|---|---|---|
| Dispatch board | Board query with sequencing/version metadata | Missing; destination hidden |
| Assign/reassign | Idempotent assignment command with concurrency guard | Missing |
| Driver acknowledgement convergence | Assignment event/read model | Missing |
| Delay/exception resolution | Audited exception state machine | Missing |
| Messaging | Thread/message/receipt/attachment APIs | Missing; destination hidden |
| Driver availability | Duty/capacity/compliance query and commands | Missing |

## Finance ownership

| Journey | Required server owner | Current state |
|---|---|---|
| Evidence-ready billing queue | Invoice-readiness query | Missing; destination hidden |
| Generate/send invoice | Idempotent invoice commands | Missing |
| Receivable follow-up | Aging query and audited reminder command | Missing |
| Match payment | Payment-evidence reconciliation command | Missing |
| Driver settlement | Statement list/detail/acknowledge/dispute APIs | Missing; destination hidden |
| COD custody | Expected/collected/discrepancy audit commands | Missing |

## Deep-link and restoration acceptance rules

Each canonical route must prove:

1. Cold launch from `billingclerk://…`.
2. Authentication/bootstrap before resource resolution.
3. Tenant and role authorization at the server.
4. Explicit loading, forbidden, not-found, offline, and retry states.
5. A safe role-authorized fallback when there is no prior stack.
6. Restoration only after current authorization and data refresh.

The first canonical deep link is `billingclerk://loads/{loadId}`. The legacy
singular in-app route redirects to `/loads/[id]`; it is not a second canonical
identity.

## Release verification

On iOS 26.5 simulator UDID
`97E1DE0A-797E-41A3-9545-A30F1FAF602B`, the signed arm64 Release build proved:

- all six role shells expose only Today/Overview, Loads, and More;
- target-only Money, Team, Operations, Dispatch, Compliance, Inbox, Drivers,
  Billing, Payments, Settlements, Reports, Earnings, and Activity destinations
  are not exposed;
- an in-app load push displays native `Loads` Back and returns to the current
  Loads root;
- inspection displays explicit Close and returns to the load;
- canonical and legacy cold URLs both resolve BC-10482;
- no-history load entry displays `Back to Loads` and returns to `Search loads`;
- read-only cannot see the inspection mutation affordance.
