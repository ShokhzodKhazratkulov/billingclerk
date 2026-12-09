# Mobile API Capability and Gap Matrix

## Implemented mobile boundaries

| Capability | Endpoint/path | Enforcement | Current status |
|---|---|---|---|
| Bootstrap profile and organization | `GET /api/mobile/v1/bootstrap` | Authenticated org context, supported role | Implemented |
| Scoped load list | `GET /api/mobile/v1/loads` | Tenant RLS; driver rows scoped by verified active-driver email mapping | Implemented |
| Inspection start/token mint | `POST /api/mobile/v1/inspections` | Capture-role allowlist, tenant scope, driver scope, vehicle selection | Implemented |
| Photo upload | `POST /api/inspect/photo` | Inspection token contract | Existing shared endpoint |
| Structured damage upload | `POST /api/inspect/damage` | Inspection token contract | Existing shared endpoint |
| Inspection field save | `POST /api/inspect/save` | Inspection token contract | Existing shared endpoint |
| Inspection sign | `POST /api/inspect/sign` | Inspection token and signature rules | Existing shared endpoint; permits one-photo signing policy |

## Missing mobile product boundaries

| Product capability | Required commands/queries | Phase |
|---|---|---|
| Authoritative load detail | Detail query with freshness/version metadata | 4 |
| Driver acknowledgement | Accept/acknowledge command with idempotency key | 4 |
| Arrival/departure/status | Server state-machine transitions with actor/time/location | 4 |
| VIN verification | Scan/lookup/confirm contract and mismatch handling | 4 |
| Inspection requirements | Server-owned required-angle policy, omission reasons, validation | 4 |
| Damage-on-photo | Image coordinates/panel/code/severity/note lifecycle | 4 |
| eBOL/POD | Generate, retrieve, share, and delivery audit | 4 |
| Offline synchronization | Command outbox, deduplication, conflict response, resumable evidence upload | 5 |
| Dispatch board | Board query, assignment, reassignment, sequencing, exceptions | 6 |
| Messaging | Threads, messages, receipts, attachments, support escalation | 6 |
| Team/availability | Roster, duty/availability, compliance, device state | 6 |
| Notifications | Device registration, preferences, event delivery, deep-link payloads | 6/8 |
| Location | Consent, trip-scoped tracking, background delivery, retention | 6/8 |
| Driver settlements | Statement list/detail, acknowledgement, dispute | 7 |
| Invoices/receivables | Billing queue, invoice detail, send/remind/collect commands | 7 |
| COD | Expected collection, confirmation, discrepancy, custody audit | 7 |
| Expenses | Capture, categorize, approve, reimburse | 7 |
| Reports | Role-scoped report queries and exports | 7 |
| Device diagnostics | Upload queue, permission, app/version, support bundle | 8 |

## Contract corrections required

- Version the legacy `/api/inspect/*` transport under the mobile boundary or
  provide a documented stable shared contract.
- Move the required inspection evidence policy to the server. The client may
  explain or preflight it but may not define a weaker or stronger hidden rule.
- Require idempotency keys for every mobile command that can be retried.
- Return conflict/current-version data for stale offline commands.
- Return server freshness and synchronization metadata rather than displaying
  static “just now” labels.
- Keep tenant, role, driver, load, vehicle, and pointer scope enforcement at the
  server boundary.
