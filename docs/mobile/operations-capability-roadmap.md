# Mobile operations capability roadmap

As of 2026-09-11, the daily operations wave is implemented in the working tree.
It is **not yet released or accepted on a physical device**. This document records
source-supported capabilities and the next product scopes; it is not release or
live-system verification evidence.

Haulspan mobile should let office staff finish routine work from a phone: book a
load, correct its details, assign a driver, open its paperwork, and handle an
issue. Haulspan Command remains the place for planning and administration until
those workflows have complete mobile counterparts. A tab, an API, or a capability
flag alone does not constitute a usable mobile workflow.

Light mode is the primary design and acceptance target. New screens should use
Haulspan's existing field components, aligned labels and controls, readable
surfaces, and at least 48-point action targets. Phone workflows should be short,
with the next action and any refusal visible on the relevant screen. Dark mode
remains supported; it is not the visual starting point.

## Daily operations delivered in code

| Workflow | Reachable mobile path | Scope and limits |
| --- | --- | --- |
| Create a load | Dispatch/Operations → New load → `/loads/new` | Unique load reference, customer search or name, pickup/delivery locations and addresses, dates, distance, 1–12 vehicles, optional active driver, rates, BILL/COP/COD instructions, and special instructions. A live connection is required. |
| Edit a load | Load detail → Edit load → `/loads/[id]/edit` | Loads current data and submits only changed fields. Existing vehicle identities are displayed but cannot be edited here; use Command for vehicle changes. |
| Recover an uncertain create | New-load form → Check reference and retry | Checks the same exact reference and offers the existing record for review. Finding an existing load is not presented as proof that this submission succeeded. Create requests are not queued offline. |
| Update office status | Load detail → Update status | Pending, In transit, or Delivered, with confirmation. Delivery updates delivery/billing dates; it does not create inspection evidence or substitute for the driver's movement workflow. Cancellation and deletion are not mobile actions in this wave. |
| Open and attach paperwork | Load detail → Documents → `/loads/[id]/documents` | Lists attached documents and opens them through the system viewer. Authorized office roles can attach rate confirmations or other evidence: PDF, JPEG, PNG, or WebP, up to 10 MB. Upload state and failures remain visible. No dedicated share, delete, or evidence-review action is added. |
| Assign or reassign | Dispatch row actions; load detail → More dispatch actions | Existing assignment command is now also reachable from detail. The new editor can include assignment. Active driver selection, existing work, Trip ownership, and settlement restrictions remain server-enforced. |
| Log a phone check-in | Dispatch row actions; load detail → More dispatch actions | Existing office command records a note for an assigned driver. A phone check-in has no fabricated GPS coordinates. |
| Handle a load issue | Dispatch row actions; load detail → More dispatch actions | Existing report, acknowledge, and resolve flow; vehicle-specific waiver/restore remains available from the queue with a reason. Resolving an issue and waiving an evidence obligation are separate actions. |

New in this wave: create/edit forms, the editor read/search endpoint, office status
sheet, load documents screen, and detail-screen access to office commands. The
assignment, phone check-in, issue, waiver, messaging, and finance foundations
already existed; this wave does not claim to have introduced them.

## Current roles and server authority

The matrix describes **office load actions** in the current implementation. “Yes”
means the role is admitted by the server; record-specific guards still apply.
Driver-specific execution and evidence capture use separate routes.

| Role | Create | Edit details | Documents: view / attach | Assign or reassign | Office status | Log phone check-in | Issues: report / decide |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Owner | Yes | Yes | Yes / Yes | Yes | Yes | Yes | Yes / Yes |
| Admin | Yes | Yes | Yes / Yes | Yes | Yes | Yes | Yes / Yes |
| Dispatcher | Yes | Yes | Yes / Yes | Yes | Yes | Yes | Yes / Yes |
| Accountant | No | Yes | Yes / No | API permits; no office assignment control¹ | Yes | No | No / No |
| Read-only | No | No | Yes / No | No | No | No | No / No |
| Driver | No | No | No / No² | No | No² | No² | Own assigned load / No |

¹ The shared load PATCH route admits accountants and has no separate
assignment-role gate. Mobile dispatch actions require `dispatch.manage`, and the
accountant editor preserves assignment when driver choices are unavailable.
This is an existing permission distinction, not a claim that accountants have an
operational dispatch screen. Finance permission design must resolve this
explicitly before expanding that role's workflows.

² Drivers retain their own arrived/picked-up/delivered workflow, native inspection
capture, and consented location check-ins. The “No” entries concern office
document management, administrative status edits, and phone check-ins on someone
else's behalf. A driver can report a problem only against their assigned load;
office roles decide it. Attaching a document does not mark an inspection reviewed
or complete.

Role enforcement sources:

- Create: `src/lib/loads/route-handlers.ts` (`POST`: admin/dispatcher, owner bypass).
- Edit, assignment, office status: `src/app/api/loads/route.ts` (`PUT`/`PATCH`:
  admin/dispatcher/accountant, owner bypass).
- Editor reads and customer search: `src/app/api/mobile/v1/loads/editor/route.ts`
  (the same edit roles).
- Documents: `src/app/api/loads/[id]/documents/route.ts` (read:
  admin/dispatcher/accountant/readonly; attach: admin/dispatcher; owner bypass).
- Phone check-ins: `src/app/api/loads/checkins/route.ts` (write:
  admin/dispatcher; read also accountant; owner bypass).
- Issues: `src/lib/mobile/operations-state.ts` (office = owner/admin/dispatcher;
  a linked driver may report/read their own assigned work, never decide).
- Native mirrors: `src/lib/dispatch-week-signals.ts`,
  `src/lib/mobile/capabilities.ts`, and
  `apps/mobile/src/lib/office-load-documents-contract.ts`.

## Existing mobile foundations and remaining limits

Navigation is role-specific. Owners and admins have Today, Dispatch/Operations,
Money, Team, and More. Dispatchers have Dispatch, Inbox, Drivers, and More.
Accountants have Today, Loads, Billing, and More. Read-only users have Overview,
Loads, and More. Drivers have Today, Work, Inbox, Pay, and More. Owner/admin
messages are reachable through More and notification links. A role label such as
“Reports” or “Approvals” in a shared label table does not mean that tab is visible.
The authority is `apps/mobile/src/navigation/role-navigation.ts`.

Inbox already supports driver/dispatch conversations. Team provides driver
visibility and contact actions; load detail exposes a driver's phone where
available. These are not a full mobile customer contact book, customer editor,
driver onboarding flow, or fleet management system.

Money/Billing already gives owner/admin/accountant finance views, eligible payment
recording, collection-report review, and expense decisions. Drivers have their
own pay, expense claims, and COP/COD collection reports. Expense approvers cannot
approve their own claims. Driver collection reports are evidence for office
review, not an automatic posted payment. Dispatcher and read-only roles have no
mobile Money tab. Broader financial workflows and permissions remain a separate
scope.

Driver Trip execution exists at `/trips/[id]` and `/trips/[id]/stops/[stopId]`.
It is not office Trip planning. `/api/mobile/v1/work` and the mobile Trip route
endpoint are driver-only. The direct-load list excludes active Trip-owned freight
for every role (`src/app/api/mobile/v1/loads/route.ts`); this prevents duplicate
execution but leaves a material office visibility gap. Do not remove that fence
to simulate Trip support. Office Trips need a proper read and command workflow.

Owner/admin PTI defect review and repair recording already have a More shortcut.
Driver PTI, cargo inspection, external-provider inspection, and collection flows
remain distinct. A fleet checklist does not satisfy vehicle cargo evidence, and
a driver's external-app confirmation does not prove reviewed broker paperwork.

## Next product scopes

| Priority | Scope to build | Definition of a complete mobile workflow |
| --- | --- | --- |
| 1 | Office Trip visibility and dispatch planning | See all active Trips and their loads, inspect stops and ownership, create/assign/replan a Trip, choose driver and equipment, and receive clear version or custody refusals. Preserve one execution owner for each load and vehicle. |
| 2 | Load and contact completion | Correct an existing vehicle manifest through the governed vehicle writer, review rate-confirmation extraction, manage customer/driver contacts, and define deliberate cancellation/archive actions that preserve evidence and history. |
| 3 | Finance permissions and complete finance tasks | Decide which fields accountants may edit and whether any dispatch changes belong in their role. Add the selected invoice, payment reconciliation, settlement review/approval, and reporting workflows with server permissions and audit history; retain existing payment and self-approval guards. |
| 4 | Fleet, compliance approvals, and settings | Expand beyond existing PTI defect repair to the agreed equipment, maintenance, compliance review, team/access, and carrier-policy settings. Include the action that resolves each approval or hold; do not ship an approval count without a reachable decision flow. |

These rows are proposed scopes, not implemented features or release commitments.
Each needs a bounded product decision, usable native entry points, matching
server authority, and its own acceptance evidence.

## Acceptance before calling this wave released

The coordinator must finish the required code gates and isolated API/DB smoke,
then test the actual iOS and Android builds. Device acceptance must cover creating
and reopening a load, sparse edits, status confirmation, document picker/viewer
behavior, denied roles, tenant isolation, interrupted requests, workspace changes,
keyboard access, and large text in primary light mode. Verify the saved result
through the running API and database, not just the screen's success state.

Release, store submission, installation, and physical-device acceptance are
separate facts. None is established by this roadmap or by source inspection.
