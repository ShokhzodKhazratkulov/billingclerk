# P2 — Compliance Home (Codex implementation prompt)

You are implementing Phase 2 of the BillingClerk UX overhaul: give the safety/compliance persona a home. Today the data layer is complete (`DriverDocument.expirationDate` is indexed for exactly this, `LoadInspection` captures full pickup/delivery inspections) but there is ZERO UI: no page, no nav item, no dashboard tile, no fleet-wide expiring-docs view, no inspections index, no DOT-audit export. Audit findings #5, #11–#15 in `docs/UX_AUDIT.md` (§A3).

## Hard rules (same as P1 — all still in force)

1. Work ONLY on branch `p2-compliance-home` (create from latest `main`). NEVER push or merge to `main`. NEVER deploy. NEVER read or write `.env*` or any secret. (Note: branch commits may auto-push via the user's own hook — that is sanctioned; `main` is not.)
2. One conventional commit per task (`feat:`/`fix:` scoped), in task order.
3. ZERO schema changes. No new Prisma models, columns, or migrations. (One exception: task 6 may add ONE npm dependency — see there.)
4. Full local gates before reporting done — CI is dead, these ARE the gate:
   `npm run lint && npm run check:loc && npx tsc --noEmit && npx vitest run && npm run build`
   Lint must stay at 0 errors; LOC ratchet must pass (new files are fine, pinned offenders must not grow).
5. House law — violations were your only P1 misses, so check FIRST for an existing helper before writing anything:
   - Money = integer cents via `src/lib/money.ts`. Dates via `src/lib/date-utils.ts` (`formatDateUTC`, `daysUntilDue`).
   - Every API route: `requireOrgSession()` / `requireRole()` (roles: `owner|admin|dispatcher|accountant|driver|readonly`, `src/lib/require-role.ts:20`), org-scoped queries via `withOrg` where transactional, zod schemas in `src/lib/validation.ts` with `parseOr400`, `captureError` on catch, `logAction` audit on writes.
   - CSV/exports: `csvEscape` from `src/lib/table-export.ts`.
   - Notifications: `await` (never `void`) — serverless teardown eats floating promises.
   - No Prisma enums; comment-documented string unions (house style).
   - Tests: vitest, colocated `*.test.ts`. Write real behavioral tests for every new API route and helper (empty-org, cross-org denial, window boundaries). No test theater.

## Context you need

- NAV lives in `src/lib/nav.ts` (data only: href/label/icon, `@phosphor-icons/react`) — shared by sidebar AND command palette. Role gating for nav visibility: `NAV_ROUTE_GRANTS` in `src/components/app-shell.tsx:73` (only `/reports` is narrowed today). Nav badges: `badgeByHref` in `src/components/app-shell.tsx:134-138`.
- `DriverDocument` (`prisma/schema.prisma:687-703`): `type` = `"License" | "MedicalCard" | "Insurance" | "Other"`, `fileKey` nullable (null = metadata-only), `expirationDate` nullable, `@@index([orgId, expirationDate])`. Existing routes: `src/app/api/drivers/documents/{route,upload,download}.ts`. Existing UI: `src/components/driver-documents.tsx` (per-driver, uses a 30-day warning window — reuse the same constant/logic, do not invent a second window).
- Driver profile duplicates license data: `Driver.licenseNumber` + `Driver.licenseExpiration` (`schema.prisma:633,640`), warning tint in `src/components/driver-profile.tsx:172`.
- `LoadInspection` (`schema.prisma:340`): `status` = `"Draft" | "PickupSigned" | "Completed" | "Voided"`, transitions enforced server-side. Const sets + helpers: `src/lib/inspection-shared.ts`. Existing GET is per-load only (`src/app/api/loads/inspections/route.ts:150` — `?loadId=`). Detail page exists: `/inspections/[inspectionId]`.
- Dashboard: `src/app/page.tsx` with `StatCard` (`src/components/stat-card.tsx`).
- File storage: R2 via `src/lib/storage.ts`; the download route shows the streaming pattern.

## Tasks (in order)

### 1. `GET /api/compliance/expiring` — fleet-wide expiring-documents API (#5, #11)
New route. Returns, for the org, all documents expiring within `?days=` (default 30, zod-bounded 1–365) plus already-expired ones, sorted soonest-first. Each row: driverId, driverName, driverStatus, docId, type, expirationDate, daysLeft, hasFile. TWO sources, merged:
- `DriverDocument` rows with `expirationDate != null` (the indexed path), and
- a virtual `"License (profile)"` row from `Driver.licenseExpiration` for drivers who have NO License-type document with an expirationDate (covers #15's drift: profile-only data must not be invisible).
Exclude Inactive/terminated drivers by default; `?includeInactive=1` to include. Any authenticated member may GET (matches existing driver-doc read posture). Tests: window boundaries (expired, day 0, day N, beyond), virtual-row dedup (License doc present → no profile row), cross-org denial.

### 2. `GET /api/inspections` — org-wide inspections index API (#12)
New collection route (do NOT bolt onto the per-load one). Query params: `status` (validated against the union), `driverId`, `loadId`, cursor pagination (`take` ≤ 100). Rows: id, status, load {id, loadNumber, origin, destination}, driver name, damage count, photo counts, createdAt, signed timestamps. Voided EXCLUDED by default, `?includeVoided=1` opts in. Never expose capture-token values (existing rule — `loads/inspections/route.ts:18`). Any member may GET. Tests: filter combos, pagination, voided exclusion, cross-org.

### 3. `/compliance` page (#11, #12, #13)
New `src/app/compliance/page.tsx` + components. Two sections:
- **Expiring documents** — table from task 1: driver, doc type, expiration, days-left chip (red expired / amber ≤30d — reuse driver-documents.tsx tint logic), link to the driver profile documents tab, window selector (30/60/90), include-inactive toggle. Empty state via `empty-state.tsx`.
- **Inspections** — table from task 2: load #, route, driver, status chip, damage count, date → links to `/inspections/[id]`. Status filter. Empty state.
Follow the structure of an existing list page (e.g. drivers or settlements) — same table primitives, same spacing. CSV export button per section (client-side, `csvEscape` on every text field).

### 4. Nav item + dashboard tile + badge (#13)
- Add `{ href: "/compliance", label: "Compliance", icon: ShieldCheck }` to `src/lib/nav.ts` (command palette inherits automatically — verify).
- No entry in `NAV_ROUTE_GRANTS` (= every signed-in member sees it, matching the APIs).
- Badge in `badgeByHref`: count of docs expired-or-expiring ≤30d. Fetch via a lightweight hook (follow `useAgentActions` pattern in `src/lib/hooks/`); add a `title=` disambiguation like the `/billing` badge (`app-shell.tsx:203`).
- Dashboard `StatCard` on `src/app/page.tsx`: "Docs expiring (30d)" count, links to `/compliance`, red/amber accent when > 0.

### 5. DOT-audit package export (#14)
`GET /api/compliance/export?driverId=` — one driver's complete document package as a single ZIP: every `DriverDocument` with a `fileKey` (fetched from R2 via `storage.ts`), filenames `{type}-{filename}`, plus a generated `manifest.csv` (doc list incl. metadata-only entries + expiration dates, `csvEscape`d). Role: `requireRole(["admin", "accountant"])` (matches the statement-download posture). `logAction` the export. Stream, don't buffer everything if avoidable. Button on the driver profile documents section + per-driver row action on `/compliance`.
**Dependency exception**: you may add `jszip` (or `archiver` — pick one, justify in the commit body) as the ONLY new dependency of this phase.
Tests: manifest correctness, metadata-only docs listed but not zipped, role denial, cross-org denial, empty-driver 404/empty behavior.

### 6. License-field dedup — one-way write-through sync (#15)
No schema change. `Driver.licenseExpiration` stays canonical for profile warnings; kill silent drift:
- When a `"License"`-type `DriverDocument` is created/updated with an `expirationDate` (upload + edit routes), ALSO update `Driver.licenseExpiration` to that date, same transaction, audit-logged as part of the same action.
- On the driver profile, if a License document's expirationDate ≠ `Driver.licenseExpiration` (legacy drift rows), show a one-line inline notice with the doc's date ("License document says YYYY-MM-DD") — display-only, no auto-heal of old rows.
Document the sync direction in a comment at the write site. Tests: sync on create, sync on update, non-License types don't touch the driver, drift notice logic.

## Report format

When done, report per task: commit SHA, files touched, what you verified (test names + counts), any deviation from this spec with reasoning. Then full gate output (lint/loc/tsc/vitest counts/build). Do NOT merge, push to main, or deploy. Flag anything you decided that this spec left open.
