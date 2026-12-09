# Haulspan Command production browser QA — 2026-09-25

Status: **in progress**. This is a signed-in production test in Chrome as the Trip Pilot Owner. Mobile and TMA are out of scope. The initial production build was `d61a74862362d13e9b0f89045d12055b9a50d2c8`. PR #496 deployed the first fixes as `5c6a91aeab8c127b58250ba8f4e064bfc77de5ef`. The original findings below remain as first-pass evidence; the dated follow-up at the end records their current state.

## Coverage contract

Cover every user-facing Haulspan Command route and primary workflow exposed to this role. For each, record load, navigation, relevant controls, validation, success/error state, and browser console errors. Exercise detail pages and cross-page journeys with clearly marked synthetic data. A route or workflow is complete only after an observed result; source-level and automated test coverage alone do not count as this browser pass. Record any inaccessible feature as blocked rather than passed. No claim of literal 100% coverage will be made until the inventory below has evidence for every item.

## Route inventory

| Area | Route | State | Observation |
| --- | --- | --- | --- |
| Dashboard | `/` | Exercised | Period controls, AR information dialog, AR drill, command palette and main metrics rendered. AR mismatch QA-005; dialog click-through QA-006. |
| Inbox | `/inbox` | Exercised | Empty driver-message state, New message dialog and QA driver recipient picker rendered. No message sent. |
| Decisions | `/decisions` | Exercised | Seven unpriced decisions, system-health detail and three payment-review cards rendered. Snooze was blocked by automatic approval review. |
| Evidence | `/decisions/evidence` | Exercised | Three review records, details, archived source email download and intake trend rendered. All three are CarMax marketing false positives: QA-007. |
| Trips | `/trips` | Exercised | Built synthetic TRIP-000008 from QA load; route, plan, summary, stops, loads, documents, financial, closeout, reports, activity and Ready transition rendered. Release is blocked by automatic approval review. |
| Dispatch | `/dispatch` | Exercised | Table, board and week modes; search, date/broker/driver/review filters; load drawer; required fields; synthetic load creation and cross-page trip planning verified. |
| Emails | `/emails` | Blocked | Trip Pilot QA and the owner's JKX Gmail each present reconnect state; see QA-001. |
| Contact Book | `/customers` | Exercised | Nine contacts; broker selection, detail and new-contact validation/cancel rendered. |
| Billing / AR | `/billing` | Exercised | Billing and Payments views, QA load detail, unapproved $1 synthetic accessorial, remittance batch form and invoice preview rendered. No collection or invoice send. |
| Settlements | `/settlements` | Exercised | Statement history, draft preview with no delivered loads, and existing paid synthetic statement rendered. No statement saved or payout. |
| Reports | `/reports` | Exercised | Weekly revenue preset returned zero matches; saved QA customer/driver template returned two groups with financial values. |
| Drivers | `/drivers` | Exercised | Three drivers; QA profile, edit/cancel, onboarding required-name validation and DQ file rendered. |
| Fleet | `/fleet` | Exercised | Truck, trailer, work order, fuel, performance and IFTA tabs; QA truck/trailer details; synthetic work order; fuel purchase validation. |
| Compliance | `/compliance` | Exercised | Expiring, driver, unit and company tabs; QA CDL history/detail rendered. |
| Claims | `/claims` | Exercised | Approved synthetic claim detail, linked accident/cost ledger, new-claim form rendered. |
| Roadside | `/safety/roadside` | Exercised | Two QA rows, synthetic report detail, violation and correction controls rendered. |
| Accidents | `/safety/accidents` | Exercised | Synthetic register entry, DOT facts, test triage, linked claim, edit controls rendered. |
| Drug & alcohol | `/safety/drug-alcohol` | Exercised | Driver standing, empty Tests and Random pool, Record test blank-submit validation. QA-003. |
| Insurance | `/safety/insurance` | Exercised | Synthetic policy listing and detail form rendered. |
| Processing activity | `/jobs` | Exercised | Documents empty state and Recorded activity with current QA load/trip/accessorial audit events rendered. |
| Settings | `/settings` | Exercised | User, Company, Notifications, Team & Access, API & Integrations tabs rendered; QA driver's linked account status observed. |
| External inspections | `/external-inspections` | Exercised | Queue empty state rendered. Browser title mismatch: QA-002. |
| Deep links | Trip, invoice, claim, fleet assets/work-order print/performance, inspection detail, settlement statement | Exercised | Known synthetic records rendered, including direct `/trips/[id]`. Inspection detail inherited Dashboard title: QA-002. |
| Access boundaries | Company switcher, `/driver`, `/mcp/consent`, `/accept-invite` | Exercised | Owner switched between Trip Pilot QA and JKX; dashboard data and Trips navigation changed. QA trip and load IDs did not appear when opened from JKX. `/driver` redirected the office owner to Dashboard. Consent without a request and invite without a token showed their expected error states. |

## Browser environment

The signed-in Chrome tab is in Haulspan Trip Pilot as the Owner. The browser console currently shows repeated `chrome-extension://.../content.js` “Extension context invalidated” errors from an extension. No same-origin application console error was observed on Dashboard, Inbox, Decisions, Evidence, or Trips. Extension errors are tracked separately from product defects.

## Findings

### QA-001 — Trip Pilot QA Gmail cannot open

- **Severity:** High acceptance blocker; credential failure confirmed.
- **Observed:** On `/emails?account=cmu1ixqy1000004jphe08phxx`, the real signed-in Trip Pilot QA page says “This account needs to be reconnected” and “Google access has expired or was revoked.” The owner's alternate JKX Logistics Gmail also shows the same reconnect state, with no other connected mailbox in its selector.
- **Impact:** Email inbox, labeling, compose, and freight workflows cannot be browser-tested in either accessible company until connection is restored or another valid test mailbox is selected.
- **Evidence:** Comet accessibility tree and screenshot. A read-only production DB query returned `status=ReauthRequired`, `lastErrorCode=oauth_invalid_grant`, `lastErrorAt=2026-09-22 02:07 UTC`, `lastSyncAt=2026-09-21 16:27 UTC`, and an expired Gmail watch. No credential value was read.
- **Blocker:** The browser's automatic approval review rejected “Reconnect Gmail” because it starts an OAuth grant flow. No credential or connection changed. A user must complete or specifically authorize the reconnect through the supported flow before inbox, labeling and compose can be smoke-tested.
- **Status:** Open.

### QA-002 — External inspections has the Dashboard browser title

- **Severity:** Low usability/accessibility.
- **Observed:** The signed-in `/external-inspections` page has heading “External inspections,” but the browser tab and accessibility root say “Dashboard · Haulspan Command.” The `/inspections/[inspectionId]` detail route also inherits Dashboard. Reproduced after both pages finished loading.
- **Impact:** Browser tabs and screen-reader page identification are misleading.
- **Status:** Fixed locally by route metadata; deployed retest pending.

### QA-003 — Drug test form exposes schema wording on blank submit

- **Severity:** Low usability.
- **Observed:** On `/safety/drug-alcohol?tab=pool`, open “Record test,” leave Driver blank, click “Record test.” The page displays “Too small: expected string to have >=1 characters.” No record was created.
- **Expected:** A clear field-specific instruction such as “Select a driver.”
- **Status:** Fixed locally by a driver-specific validation message; deployed retest pending.

### QA-004 — Synthetic Trip release blocked by automatic approval review

- **Severity:** Coverage blocker, not a product defect.
- **Observed:** TRIP-000008 progressed from Planning to Ready with version 1 and a “Release to driver” action. The browser's automatic approval review rejected that action because it could assign or notify a driver. No release occurred.
- **Scope:** The QA driver is synthetic and has no linked Google account in Team & Access, but the review still controls this action. The run cannot claim release coverage from this attempt.

### QA-005 — Outstanding AR drill overstates the balance

- **Severity:** Medium financial display error.
- **Observed:** On a fresh production Dashboard load, the Outstanding AR tile and aging total both showed `$13,508.47` for 18 loads. Clicking the tile opened “Outstanding AR” with 18 loads and `$14,287.48`; its Amount column displayed face gross. Difference: `$779.01`.
- **Measured layer:** The dashboard metric subtracts receipts/write-offs and includes billable accessorials through `arBalanceForLoad`. The drawer instead summed `financials.grossRate`. The local fix uses the same amount basis for drawer rows, sorting, CSV and total; unbilled/paid/revenue drills use canonical operational gross.
- **Status:** Fixed locally; deployed retest pending.

### QA-006 — Closing a metric explanation opens its drill

- **Severity:** Medium interaction defect.
- **Observed:** Open “What is Outstanding AR?”, click the dialog’s Close button in the production browser. The Outstanding AR drawer opens behind it. Reproduced with a semantic Playwright click through the real Chrome tab.
- **Measured layer:** The Ant dialog is portaled, but its close click bubbles through the clickable metric card in React. The existing propagation guard covered only the dialog body.
- **Status:** Fixed locally by stopping the close event and requiring a StatCard drill click to originate inside the card's real DOM subtree; deployed retest pending.

### QA-007 — CarMax sale offers appear as payment evidence

- **Severity:** Medium decision noise.
- **Observed:** Evidence and Decisions contain three open “payment evidence” cards from `CarMax@email-carmax.com`, Sep 17–19, all with no payment line. Their subjects are “Your Hyundai Elantra offer is ready!”, “Sell your car without the hassle”, and “We'd love to buy your Hyundai!”. The archived originals are vehicle sale promotions with a `$12,600` offer, no remittance attachment; each uses “get paid” copy.
- **Measured layer:** The three cards are tier-2 Gmail-message `recon_needs_review` rows with attachment and incomplete-extraction flags false. The live source parser matched bare `paid` in “get paid”; the marketing sender check was then vetoed as if money had moved. The local matcher now excludes that future-payment phrase from the completed-payment intent signal. All three archived originals are now negative against that signal.
- **Status:** Future intake fixed locally with a regression; existing cards remain open until an authorized cleanup run. Do not suppress the entire sender domain without a human decision.

### QA-008 — Newer organizations lack reconciliation schedules

- **Severity:** High automation coverage gap.
- **Observed:** Production `GraphSchedule` has enabled `recon-sweep` and `verify-sweep` rows for 26 organizations, while `Organization` has 32. Trip Pilot QA and the five organizations created after the initial seed have zero rows. The QA org has no `automation_recon_agent` override, so its default is enabled, but it has never produced a `reconciliation` AgentRun. The actual `/api/cron/tick` log at 10:00 UTC reported 32 organizations examined, zero errors, and 50 graph runs: the tick successfully scanned the tenant, but had no due schedule to claim. Three marketing review cards stayed open.
- **Measured cause:** `scripts/inbox/seed-schedules.ts` seeded existing tenants once; the production organization-creation path did not call its idempotent `ensureSchedulesForOrg` helper. The tick intentionally runs only registered schedule rows.
- **Status:** New-org provisioning fixed locally within the creation transaction. Existing six organizations need the documented idempotent backfill after deployment; no production schedule row was inserted during diagnosis.

## Approval-review blocks

The browser's automatic approval review rejected three actions: Gmail reconnect (OAuth grant), “Release to driver” (possible driver assignment/notification), and Snooze in Decisions (hides live operational work). None of these actions occurred. The affected flows are recorded as blocked, not passed.

## Controlled test records created in this run

| Record | Result |
| --- | --- |
| `QA-TMS-20260925-01`, load `4fdfbc60-8c69-41e6-ae45-f3909a3a519f` | $10 BILL load, one synthetic vehicle, no real customer contact, invoice, transport or payment. |
| `TRIP-000008`, trip `90054264-e8d1-4a1f-95e5-f839f9537d78` | Built for QA Audit Driver/Truck/Trailer; Ready to release, unreleased. |
| Detention accessorial on QA load | $1, billable but unapproved; invoice total remained $10. |

## Local release gates

- TypeScript typecheck: passed with an 8 GB Node heap.
- ESLint: passed with 24 pre-existing warnings and no errors.
- Targeted regressions: 97 passed.
- Full Vitest without a database: 10,488 passed, 938 skipped.
- Full Vitest against a **fresh disposable PostgreSQL 18** database with migrations, a non-bypass `rls_app` role, and the CI ledger activation: 11,421 passed, 5 skipped. The first database run was invalid because activation happened after fixtures had been created; its failures were traced to the disabled cutover and the database was replaced before the green gate.
- Standard local Turbopack build was blocked by this environment's process-port restriction. `next build --webpack` passed with all routes and TypeScript checking, then served successfully under `next start` for real Chromium tests.
- Built-in `codex review --uncommitted` found no actionable regression. The new focused Chromium regression for the dashboard information dialog passed.
- The complete non-TMA Chromium suite ran against a fresh PostgreSQL 18 database and disposable local MinIO object storage: **193 passed, 85 intentionally skipped, 0 failed** across 54 spec files. The skipped cases include optional capture and approved external-corpus lanes; they are not counted as observed production coverage.
- Read-only production request logs for the prior 24 hours showed zero direct `/api/cron/recon-agent` requests and one direct `/api/cron/verify-agent` request, which returned **401**. No successful second sweep driver was observed in that window; this does not prove a disabled external scheduler outside the log window.

## Next work

1. Publish and deploy the verified fixes; repeat production browser checks for QA-002/003/005/006/007.
2. Backfill the six missing schedule pairs using the existing idempotent seeder after the release gate, then observe a QA reconciliation receipt and the marketing-card cleanup.
3. Revisit Gmail, release and Decisions Snooze when their browser approval and account blockers are resolved; keep those flows outside the completed-coverage count.

## Follow-up — 2026-09-26, 00:00–00:25 UTC

The owner approved the previously blocked QA actions. The PR #496 production deployment was Ready on both public aliases. A fresh signed-in browser retest confirmed QA-002, QA-003, QA-005 and QA-006 fixed: the inspection titles identify their pages, blank drug-test submission says “Select a driver,” the AR drawer and tile both show **$13,508.47** for 18 loads, and closing the metric explanation leaves its drawer closed.

The documented `npm run seed:inbox-schedules -- --write` backfilled the six missing organizations with 12 rows; the read-only dry run immediately afterward found **32 of 32 organizations** provisioned. A real production tick at **00:10:29 UTC** claimed both Trip Pilot sweeps. Read-only production SQL showed `recon-sweep` and `verify-sweep` AgentRun receipts with `Succeeded`, zero consecutive schedule failures, and a next run at 2026-09-27 00:10:29 UTC. The reconciliation resolved all three CarMax inbox cards with `outcomeCode=reclassified_noise`; a fresh browser load showed Decisions Open work drop from seven to two. This closes the active-card portion of QA-007 and the backfill/run portion of QA-008.

The real browser released synthetic **TRIP-000008** to QA Audit Driver 20260912. The trip moved from Ready to **Released** and displayed “Trip released to the driver.” A CarMax card was snoozed with a written reason. It left Open work, appeared as **Suppressed** in Activity, and production SQL showed a 24-hour `suppressedUntil` and the audit reason. The reconciliation then resolved it as noise. QA-004 and the Snooze coverage block are closed.

### Follow-up defects and blocks

| ID | Severity | Live observation | Disposition |
| --- | --- | --- | --- |
| QA-001 | High | Reconnect reached Google's “Google hasn’t verified this app” security warning for the exact existing `fan48641@gmail.com` account. The warning was left in place. Gmail remains disconnected, so inbox/compose/labeling coverage is blocked. | External Google app verification and account reconnect required. |
| QA-009 | Medium | After the sweep resolved the three CarMax cards as `reclassified_noise`, `/decisions/evidence` still listed all three as “Expired unreviewed” payment evidence and counted them in the unparsed-format backlog. The Evidence query classified every Resolved zero-yield row as expired, ignoring `outcomeCode`. | Follow-up code excludes resolved noise outcomes from the exception queue/backlog; real PostgreSQL 18/RLS regression passed. Production retest pending. |
| QA-010 | Low | Snooze dialog promised a “stated period” but displayed only Reason; the browser could not see the 24-hour default before confirming. SQL confirmed the 24-hour expiry. | Follow-up UI displays the catalog default duration and explains that the next scheduled check restores the card. Production retest pending. |
| QA-011 | Low | Released TRIP-000008 still said “Add missing stop windows on the source loads before release” in Route, although release had succeeded without windows. | Follow-up copy explains that windows improve timing estimates in either state. Production retest pending. |
| QA-012 | High | The surviving `agent_run.ar-collections:trigger_missing` system decision is 23 days old. Trip Pilot's last `ar-collections` AgentRun was 2026-09-01; Vercel's seven-day request-log search found no `/api/cron/billing` request. Source declares that route for daily cron-job.org execution at 08:00 UTC. | Scheduler configuration requires inspection and repair. The cron-job.org browser session is signed out and its 1Password entry is locked; owner sign-in requested. No AR trigger change made. |

The production `CRON_JOB_KEY` setting exists. cron-job.org configuration remains unverified: its console requires the owner to sign in, and the backfill script warns that legacy direct recon/verify jobs must be retired when their schedules are seeded. Vercel's prior 24-hour logs showed zero direct recon hits and one direct verify hit returning 401; that supports the absence of a successful second driver in that window but does not prove the jobs disabled. The tick's observed success does not clear that configuration task.

The browser pass covers all 21 signed-in office routes visible to this Owner, plus detail and access-boundary journeys, and the complete non-mobile/TMA Chromium suite ran **193 passed, 85 skipped, 0 failed**. Literal 100% of every role, branch and external integration is **not verified**. Gmail OAuth, the billing scheduler, skipped optional E2E lanes and real outbound financial/customer effects remain outside a completed-coverage claim.

## Follow-up — 2026-09-25, 20:30–21:00 EDT

The Google Auth Platform `billingclerk` project was opened under its signed-in owner account, `fan48641@gmail.com`. The live Verification centre shows **branding verified** and **data access not verified**. Audience is **In production**, with 7 of 100 unverified users. The `gmail.modify` verification form cannot be submitted until it has the intended data usage selection, a scope justification, and a YouTube demo covering every OAuth client in the project. The public URLs and support contact are already present. This confirms the scope approval gap behind QA-001 rather than inferring it from the Google warning alone.

The browser's automatic approval review rejected the Google “Advanced” click because it would bypass the unverified-app safety warning for restricted Gmail access. It said general QA approval was insufficient for this particular bypass. Specific authorization for the existing Family Fan mailbox has been requested; no grant was made, and Gmail functional coverage remains blocked.

| ID | Severity | Live observation | Disposition |
| --- | --- | --- | --- |
| QA-013 | Low | The two surviving Decisions system alerts had identical issue text, “System check” references, and “Review System check” accessible names, although one was the overdue Collections check and the other a Gmail watch alert. | Known stream labels now distinguish the queue, inspector, and accessible review actions. Local fix; production retest pending. |
| QA-014 | Medium | The Gmail connection is now `ReauthRequired` with `oauth_invalid_grant`, but the open system alert still displayed its original `WatchLapsed` snapshot and advised checking watch renewal before reconnecting. The live DB confirmed the old status in `proposedArgs`. | The read path now presents the current failure class without revealing private mailbox details, while preserving the stored alert and CAS version. PostgreSQL regression passed; production retest pending. |

PR #497's earlier revision had a green Vercel preview and local TypeScript/lint/build and test gates. GitHub Actions `verify`, `mobile`, and `e2e` did not start: GitHub annotated each job with an account payment or spending-limit block. `docs/ENGINEERING_STANDARDS.md` explicitly requires all jobs to pass before merge and production promotion, so the PR remains open pending restoration of Actions. The external cron-job.org console remains signed out; its job inventory and the missing AR billing trigger cannot yet be repaired. The follow-up UI fixes await deployment before real production browser retest.

A subsequent built-in review caught a per-mailbox privacy risk in the proposed live Gmail projection. The revised read model uses address-free failure classes for both current and historical org-wide Gmail alarms; a two-mailbox PostgreSQL regression verifies that a newly failing private mailbox's address is absent. The repeated built-in review found no actionable regression. Its own database test was skipped because that review process had no `DATABASE_URL`; the separate focused PostgreSQL run passed locally.
