# Changelog

All notable changes to Haulspan Command are documented in this file.

## [0.11.4.3] — 2026-09-16

### Changed

- Use `exadotllc@gmail.com` as the public Haulspan support and OAuth contact address.

## [0.11.4.2] — 2026-09-16

### Added

- Public Haulspan product, privacy, and terms pages for Google OAuth publication, with links available from sign-in before JavaScript loads.
- Exact-path public access checks that preserve authentication for operational routes and lookalike URLs.

## [0.11.4.1] — 2026-09-15

### Fixed

- Made the chart loading browser check identify the active server's chart module and hold only its browser request, preserving normal authentication and hydration in production and development.

## [0.11.4.0] — 2026-09-15

### Fixed

- Denied office pages and APIs to Driver accounts while preserving native own-driver and self-profile access.
- Prevented Gmail mailbox sharing rules and legacy grants from granting Drivers office email access.
- Added Driver web guidance with company switching and recoverable sign-out, plus live-session role-boundary regressions.

## [0.11.3.0] — 2026-09-15

### Fixed

- Made browser confirmation and modal workflows wait for opening motion to finish before interacting.
- Isolated each driver-retire test invocation and verified its successful DELETE response before accepting row removal.

## [0.11.2.0] — 2026-09-15

### Fixed

- Kept chart loading messages readable in light and dark themes and exposed them as named status updates.
- Gave the complete Compliance document journey enough test time for its final session cleanup while retaining all assertions.

## [0.11.1.1] — 2026-09-15

### Fixed

- Made Billing browser checks wait for column and due-date dialogs to finish opening before interacting.

## [0.11.1.0] — 2026-09-15

### Fixed

- Updated web, document/email parsing and image-processing dependencies to patched releases.
- Kept both audit workbook exporters compatible with the maintained spreadsheet library.
- Made toolbar regression checks wait for Search to initialize before measuring the page.

### Changed

- Release checks now reject known moderate-or-higher dependency vulnerabilities and browser tests that pass only on retry.
- Browser checks run alongside the other isolated CI jobs to reduce release waiting time.

## [0.11.0.0 / Mobile 2609.09.10 / Android 12] — 2026-09-12

### Added

- Added native office load creation and editing, customer search, driver selection, status updates, and document attachment and viewing with the existing server role permissions.
- Added Android Firebase configuration and verified notification registration, with durable request ordering that prevents an older request from restoring a revoked token.

### Fixed

- Kept long load forms usable with the Android keyboard and large text, corrected scheduled delivery labels, and fixed navigation after successful saves.
- Hardened workspace switching and recovery against delayed requests and newer sign-ins, with atomic native cookie and selection persistence.
- Restricted office document reads to authorized office roles and repaired fresh-database token-transfer grants.

### Release

- Prepared for TestFlight and Android internal testing. Deployment, artifact and distribution evidence will be recorded in the [release handoff](docs/handoffs/2026-09-11-mobile-operations-android.md) after verification. Marketing version remains 1.0.0.

## [0.10.0.0 / Mobile 2609.09.9 / Android 11] — 2026-09-11

### Added

- Added one optional routine PTI per driver and rig each day, carrier-required inspection schedules, timestamp and location evidence, report archiving, and separate reports for new defects, changed equipment, and repairs.
- Added broker inspection app handoffs and pickup/delivery confirmation without duplicate Haulspan cargo inspections. Dispatch reviews the actual external BOL/POD evidence separately.
- Added COP payment terms with pickup collection reminders and kept COD collection at delivery. Drivers can report full, partial, or no collection; office review retains receipts without automatically posting payments or deducting payroll.

### Fixed

- Hardened offline recovery, equipment changes, inspection evidence ownership, movement locks, and repeat confirmation prompts.
- Preserved append-only inspection evidence permissions in both production migrations and database setup recipes.

### Release

- Deployed the API and all three migrations, then passed 47 live workflow checks with guarded synthetic-data cleanup. Haulspan iOS build 2609.09.9 is processed and available to the Team (Expo) internal TestFlight group. Android internal APK versionCode 11 passed signature, install and light-mode launch verification. Marketing version remains 1.0.0; existing app identities and signing remain unchanged. See the [release handoff](docs/handoffs/2026-09-11-driver-workflow-policies.md) for exact build and deployment evidence.

## [Mobile 2609.09.8] — 2026-09-10

### Added

- Added the supplied PTI visual kit with aligned zone heroes, a walk overview and item illustrations, verified primarily in light mode and at large text sizes.
- Added physical-camera capture and an organization setting requiring a photo for each failed inspection item, enabled by default and enforced by the API.
- Added atomic inspection/photo submission and durable recovery fencing so retrying or repairing a rejected upload cannot create conflicting signed reports.

### Fixed

- Preserved complete inspection instructions and reachable footer actions at accessibility text sizes.
- Sized initial evidence uploads within the measured ingress allowance while retaining original photos and reporting actionable preparation failures.
- Preserved accepted photo evidence after ambiguous transaction failures and made local photo removal durable before file deletion.

### Release

- API and migration deployed on 2026-09-11 UTC. Haulspan iOS build 2609.09.8 passed IPA verification, finished Apple processing, and is available to the existing Team (Expo) internal TestFlight group. Android preview versionCode 10 passed APK signature/package verification. Existing Apple app identity and signing remain unchanged.
- Old writers drained before live QA and TestFlight submission. Any rollback must retain fence-aware writers. With required photos ON, old clients must update before submitting a new failed inspection. Physical camera verification remains pending; see the [release handoff](docs/handoffs/2026-09-10-pti-visual-kit-wave7.md#verified-release-status-2026-09-11-utc).

## [Unreleased] — Wave D, 2026-09-07

### Added

- Added the Fleet workspace: truck and trailer list with a single-authority KPI strip, unit pages with General, Documents, Inspections, Maintenance, Fuel and Performance tabs, edit, retire and restore.
- Added work orders with a seeded service-type catalog, priced lines in integer cents, DVIR defect handoff through the existing resolution writer, per-unit cost history and a printable repair sheet.
- Added preventive maintenance schedules by days or miles with a derived, never stored, due state surfaced on the unit page, the Fleet strip and the Compliance expiring table.
- Added a fuel ledger with manual entry, an operator-mapped statement import (no vendor format assumed), per-unit MPG, and per-driver chargeback of flagged purchases onto settlements.
- Added per-unit economics (revenue, driver pay, fuel, maintenance, margin, RPM, CPM, MPG) with one attribution gate and a required Unattributed bucket.
- Added the drug and alcohol program register (pool memberships, tests, per-driver standing) as an admin-only surface with every read audited.
- Added the insurance policy register with structured limits, terms and certificate holders, and its expiries in the Compliance expiring tab.
- Added notification rules (rule, lead days, channel) with an in-app alerts bell and a daily email digest that sends once a sending domain is configured; new cron endpoint `/api/cron/notifications`.
- Added driver escrow accounts with contribution and release settlement lines, the `escrow-release` earning kind sign-tested at every settlement layer, and finalize-time re-derivation of the balance under the lock.
- Added the AR worklist bulk actions (resend, call log, generate) and an AR export with aging buckets.
- Added KPI strips to the claims, roadside, accidents, compliance and billing registers, each number summed by one server reader.
- Added the IFTA quarterly worksheet: entered jurisdiction miles per truck over the fuel ledger, fleet MPG, taxable and net gallons per member jurisdiction, no tax rates, labelled a worksheet.
- Added a driver onboarding wizard over the existing driver, trip-pay policy, recurring deduction and compliance document routes.

### Changed

- Moved the canonical public-origin fallback to `https://haulspan.app` after the domain cutover; the retired Vercel host is reachable only through the trusted-origins list for pre-cutover sessions.
- Fuel, work-order and maintenance mutations now invalidate the fleet-economics and IFTA caches; settlement cache invalidation also refreshes escrow and fuel.
- Driver statements show non-load earnings (escrow releases) in their own table; the mobile settlement contract is unchanged.

### Operations

- Register `GET /api/cron/notifications` (bearer `CRON_JOB_KEY`, `30 8 * * *` UTC) at cron-job.org; deploy applies the additive Wave D migrations with `prisma migrate deploy`.

## [0.5.0.0] - 2026-09-01

### Added

- Added a tenant-scoped payment ledger with retained receipts, reversals, short-pay and adjustment reasons, payment methods, references, provenance, and remittance-batch history.
- Added payment posting and reversal workflows to Billing, load detail, native APIs, reconciliation approvals, mobile finance, Telegram, and confirmed-payment audit commands.
- Added an additive PostgreSQL 18 migration, legacy-cache backfill, restricted-role RLS/ACL guards, and a database-owned rolling-deployment cutover gate.

### Changed

- Made the ledger the canonical payment authority while retaining integer-cent invoice caches as server-derived read models for AR, analytics, customer balances, MCP, and QuickBooks synchronization.
- Replaced the legacy mark-paid dialog with explicit posting details and retained payment history, including idempotent replay and reversal receipts.

### Fixed

- Hardened concurrent payment, repricing, invoice-void, QBO inference, Inbox bulk, and legacy-writer paths so stale or partially committed work is refused or reported without concealing durable money changes.
- Added pre-promotion and post-drain reconciliation gates that retain legacy corrections, prove zero cache drift, and make canonical activation monotonic and irreversible.

## [0.4.0.0] - 2026-08-31

### Added

- Added a tenant-scoped accident register with retained driver, equipment, load, Trip, cargo-VIN, location, police, and adjudication evidence; all new tenant tables use forced PostgreSQL row-level security.
- Added explicit three-state §390.5 recordability and §382.303 testing triage, preserving unknown facts for compliance review instead of presenting them as definitive decisions.
- Added accident-specific history and download access for every police, governmental, or insurer report attachment, plus controlled cargo-claim seeding and exact same-load Claim attachment.

### Fixed

- Made Accident creation replay-safe across lost database acknowledgements and subsequent edits, and aligned Claim seeding with the canonical lock order under concurrent writers.
- Preserved explicit bobtail selections and immutable driver-name snapshots across Load/Trip refreshes, while preventing unsaved accident drafts from composing with seed, upload, archive, or another drawer row.
- Reconciled all Claim and Accident cache families after both successful and ambiguous mutation outcomes, awaiting every invalidation before mutation settlement.
- Kept internal accident-report storage behind its dedicated preflighted route and durable receipt protocol, with no generic compliance upload path or undiscoverable retained versions.

## [0.3.0.0] - 2026-08-30

### Added

- Added tenant-scoped cargo, property, and third-party claims with lifecycle transitions, optimistic locking, server-derived permissions, and PostgreSQL row-level security.
- Added immutable links from claims to signed inspection damage evidence, repair estimates and invoices, an append-and-void cost ledger, and a downloadable evidence packet with vehicle-frame artwork.
- Added claim rollups to load detail while keeping `Load.claimCents` unwritten; claim and cost amounts remain integer cents through the shared money boundary.

### Fixed

- Made repair-invoice upload, replacement, and unlink safe across lost storage and database acknowledgements by using receipt-aware durable storage intents and deferred shared-pointer cleanup.
- Kept retained claim forms, evidence selections, cost drafts, dialogs, and file pickers bound to the server version from which their input was derived, preventing stale edits from bypassing optimistic locking after a refetch.
- Rejected missing and empty multipart optimistic-lock versions before numeric coercion.

## [0.2.0.0] - 2026-08-30

### Added

- Added a tenant-scoped roadside inspection and violation register, including load and driver linking, report numbers, certification, lifecycle transitions, and archived read-only inspection access.
- Added violation capture with server-derived out-of-service and total-fine rollups, using integer cents.
- Added roadside report upload, replacement, and download with isolated storage namespaces and durable, receipt-aware cleanup.
- Added an aggregate-only storage cleanup endpoint for external cron-job.org scheduling, authenticated exclusively with the dedicated `CRON_JOB_KEY` bearer secret and bounded to a 24-second work budget.
- Added migration coverage verified on PostgreSQL 18, plus row-level-security, concurrency, authorization, API, UI, storage-failure, and end-to-end journey coverage for the roadside workflow.

### Changed

- Aligned local and CI database gates with production PostgreSQL 18 semantics and documented the production-major parity requirement.
- Prevented driver deletion while a driver or co-driver remains linked to a roadside inspection.
- Bounded violation lists, tenant load search, cleanup admission, per-organization work, storage calls, and externally visible worker responses.

### Fixed

- Closed report replacement, stale-pointer, retry fairness, bounded fleet discovery, truthful cron-job.org failure signaling, filename binding, malformed JSON, archived deep-link, and concurrent lifecycle edge cases found during adversarial review.
