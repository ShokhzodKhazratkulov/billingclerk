# Haulspan frontend workspace review

Implementation of the September 7, 2026 Haulspan × Datatruck frontend brief. This report records implementation and predeployment verification; the release PR tracks production promotion. Write-path verification used an isolated local database.

## Scope and architecture

Kept Next.js 16, React 19, Ant Design 6, TanStack Query, the existing Geist/Manrope typography, dark navigation and blue accent. No dependency, framework, database schema, money formula, permission or integration migration.

- **Shared system:** 56px header, 232px sidebar, fluid 16–24px gutters, 24/32px headings, restrained panels, compact metric/empty states, grouped navigation with existing URLs. Table text is 14px; ordinary rows are about 48px with a persistent 40px compact option. Rows can grow for meaningful content.
- **Dispatch:** eight default operational columns, combined route, pinned identifier, readable customer/vehicle content, explicit net/contribution labels, top toolbar with working density/columns/export controls. Optional finance and separate-route columns remain available. Board lanes and Week controls use tighter framing; existing assignment, chronology and drag behavior remain intact.
- **Billing:** the existing receivable total becomes a compact, explicitly scoped strip. Money stays right aligned and tabular. Due dates are readable until opened in a focused Save/Cancel dialog. The dialog survives optimistic updates that move the record outside an active filter.
- **Inbox and Evidence:** compact queues preserve every distinct record and server priority/cursor order. Review opens a 720px inspector with existing source links, uncertainty, explanations and permitted actions. Payment evidence, invoice balance, estimates and unknown amounts remain distinct. Health warnings retain their consequence, scope and timestamp.
- **Load creation/details:** New load, Import rate confirmation, Enter manually and Create load labels; 900px form and up to 1200px with a local source preview. PDF/image/text preview reuses the user's input and revokes blob URLs on reset/close. The 720px record inspector has five task groups; field Edit/Save/Cancel retains failed drafts. VINs, vehicles, equipment, inspections, signatures, claims, documents, routes and billing sections remain present.
- **Other screens:** four primary Dashboard metrics and compact attention cards; settlement history before its separate creation workspace; Reports presets before an expandable builder, retaining financial-grain warnings; compact Contact Book and Settings; Jobs renamed Processing activity. Shared shell, table, metric and empty-state improvements also apply to Drivers, Compliance, Claims, Roadside and Accidents.

The initial checked-out baseline differed from the live deployment: Billing's tall summary cards and the Fleet, Insurance and Drug & alcohol routes from the supplied audit were absent at that point. That was a baseline inventory finding, not a claim about the rebased release. The upstream rebase preserves those routes, notifications and the newer Billing controls. Billing now keeps its canonical Outstanding AR, Overdue (31+ days), Unbilled, delivered and Paid metrics in a compact Summary popover, alongside Export AR, invoice-readiness refresh and the existing ledger actions. No replacement business rules or financial calculations were introduced.

## Measurement and screenshots

Before screenshots use the original checkout and the same synthetic local tenant. They are safe to share and contain no production customer records. The live audit was independently checked before implementation. The measurements, captures and test totals below document the completed implementation before the upstream rebase; they are historical evidence, not a new verification claim for the rebased build.

| At 1366×768 | Before | After |
|---|---:|---:|
| Dispatch first record | 542px | 250px |
| Billing first record | 530px | 345px |
| Ordinary Dispatch row | 75px | 48–49px |
| Inbox | Repeated cards below the fold | Eight compact decisions visible |

The same three screens were also captured at 1440×900 and 1920×1080. Dispatch starts at 250px at all three sizes; Billing starts at 305px at the two larger sizes. Inbox starts at 360px with 48px rows. All nine captures have no document-level horizontal overflow. Long customer names are allowed to grow the row; the large-amount Billing fixture is deliberately taller than ordinary rows.

| Screen | Before | After |
|---|---|---|
| Dispatch | [Before](frontend-workspace/dispatch-before.png) | [After](frontend-workspace/dispatch-after.png) |
| Billing | [Before](frontend-workspace/billing-before.png) | [After](frontend-workspace/billing-after.png) |
| Inbox | [Before](frontend-workspace/inbox-before.png) | [After](frontend-workspace/inbox-after.png) |

[Raw desktop measurements](frontend-workspace/desktop-measurements.json) retain every captured viewport.

## Dispatch Week and Board follow-up

A second live pass reproduced additional layout defects in the running local application. These were presentation and interaction defects; no incorrect assignment or money calculation was inferred from a card's appearance.

- Board now fills its workspace with three equal columns. Every populated driver group has its own visible label, so independently stacked columns cannot imply a false horizontal driver association. Empty groups collapse at rest; permitted drop targets reappear during a drag. Long columns scroll within focusable workspaces; totals and the existing 15-card history window remain unchanged.
- Week uses fluid day tracks with readable minimum widths and internal horizontal scrolling when necessary. The filters share the layout-switch row. The undated count stays visible across week paging in a 39px disclosure; expanding it restores every undated card and its driver context.
- Busy days show two cards followed by an explicit “Show more.” Expanding restores all cards in pickup order. Day and weekly totals always include the full set. Quiet driver lanes are 72px high. Full load identifiers, wrapped routes, large amounts and per-leg vehicle disclosure remain readable; status controls occupy a separate footer instead of covering card content.

| Measured Board geometry | Before | After |
|---|---:|---:|
| Unused right space at 1366×768 | 148px | 0px |
| Unused right space at 1920×1080 | 695px | 0px |
| Column width at 1920×1080 | 304px | 539px |
| Board height at 1366×768 | 2062px | 508px, with internal scrolling |

[Board before](frontend-workspace/dispatch-board-before-1366.png) · [Board after](frontend-workspace/dispatch-board-after-1366.png) · [Raw Board comparison](frontend-workspace/dispatch-board-comparison.json).

[Week before](frontend-workspace/dispatch-week-before-1440.png) · [Week after](frontend-workspace/dispatch-week-after-1440.png). This pair uses the same eight-load fixture with four vehicles on one load, long references/routes, a large amount and one undated load; fresh synthetic record IDs differ. The grid moved from approximately 411px to 259px from the viewport top.

The same original 35-load synthetic tenant was used for both Board captures. Week's grid begins at 259px at all three requested desktop sizes; the 24-load day initially shows two records in a 427px row. At 2560px the grid fills its available 2278px width, with no unused track space. Narrower screens retain internal calendar scrolling. Empty days remain aligned within their driver's row; the calendar does not invent records to fill those cells.

Follow-up checks: **35/35 focused browser cases** passed against the optimized localhost build, including eleven new Week/Board cases at 1366, 1440, 1920, 683 and 2560px. They cover overflow, full identifiers, multi-vehicle/VIN inspection, expansion/order/totals, undated paging, quick-add draft cancellation, keyboard opening and drag cancellation. A real pointer drop into a newly revealed target returned 200 and persisted the correct driver/status in the disposable database. The full unit suite passed **9,466 tests in 1,007 files**, with the existing 782 tests skipped; production build, TypeScript, lint and LOC checks passed.

The final optimized build also passed the **five existing Week tests and three additional keyboard/accessibility/zoom checks**. Expanded Week, open status menu and Board axe scans returned zero violations. Native 200% zoom produced a 683px layout viewport from a 1366px browser, with no document overflow; both layouts retained inspector keyboard opening, Escape and focus return. Closing the status popup is immediate, and its selected text keeps normal opacity while open. The permanent regression covers open-menu contrast and status-close → keyboard-drag → Escape with zero writes. An intermittent immediate-cancellation probe in the development build did not recur in the final instrumented optimized-build run; the existing drag engine remains unchanged. [Keyboard and native zoom evidence](frontend-workspace/dispatch-keyboard-zoom-verification.json).

## Verification results before the upstream rebase

- Optimized Next.js production build, generated route validators and standalone TypeScript: pass.
- Unit suite: 1,007 files / 9,466 tests passed; existing 123 files / 782 tests skipped. Final targeted Dispatch/Select checks also pass (41 tests).
- Focused browser suite: **35/35 passed** against the optimized local build; existing Dispatch table suite: **8/8 passed**, including pagination reset, sticky headers and real isolated driver reassignment. Save/Cancel, failed retries, source previews, keyboard focus, sorting, selection and persistence are covered.
- Full lint: zero errors, 27 existing warnings. LOC ratchet and `git diff --check`: pass.
- [Screen coverage](frontend-workspace/screen-coverage.md): 64 settled route/viewport captures, covering 16 available surfaces at 1366×768, 1440×900, 1920×1080 and 683×768. No document overflow or page/HTTP errors. All 16 desktop axe scans have zero serious/critical violations; this is a scoped automated check, not a WCAG certification.
- Native [200% zoom evidence](frontend-workspace/native-zoom-verification.json): core lists, queue inspector keyboard/Escape/focus return, and New load draft protection passed. [Inspector screenshot](frontend-workspace/inbox-inspector-200-percent.png).
- [Dashboard after](frontend-workspace/dashboard-after.png): primary metrics and Needs Attention fit above the fold at all three desktop sizes. Incomplete setup remains immediately afterward.
- An independent Opus 4.6 review found no material changes to money, tenancy, concurrency safeguards or server/client boundaries.

## Rebased release verification

The rebased release retains the upstream Fleet, Drug & alcohol and Insurance routes, notification controls and Billing capabilities while applying the shared workspace presentation. TypeScript, the optimized Next.js production build, full lint (zero errors, 27 existing warnings), LOC and diff checks pass. The full unit suite passes 9,710 tests in 1,073 files, with 847 existing tests skipped. An independent integration review also passes 54 focused navigation, AR, KPI and notification tests. The live production build logs confirm 122 applied migrations and no pending migrations; this release adds no schema changes.

Browser verification covers the Summary popover's canonical metric labels, search/filter scope, Escape dismissal and focus return, plus a filtered Export AR download from the disposable tenant. All 36 focused browser regressions passed against the final optimized build. Eight additional Fleet, Insurance, Drug & alcohol and Settings checks passed at 1366px and 683px with no document overflow, HTTP/page errors or attempted writes. Insurance now visibly retains its premium basis and expiry period; the shared metric component renders existing context for non-interactive metrics as well. [Rebased route evidence](frontend-workspace/rebased-route-verification.json). GitHub Actions remains blocked by the existing account billing limit; the owner-approved local-gate process is documented in `handoffs/2026-09-07-wave-d-closeout.md`.

## Verification procedure

The development app uses a disposable PostgreSQL 18 database with synthetic organizations, a non-superuser/non-BYPASSRLS application role, and all existing migrations. No `.env` or production credential was copied into the preview/build checkouts. The payment cutover gate stays disabled. Source-preview tests intercept extraction and creation using synthetic input; due-date/record-field save tests exercise the real local API and database.

`playwright.frontend.config.ts` runs the focused regression suite against an explicitly started localhost app. It requires `E2E_TEST_MODE=1`, `NODE_ENV=test`, a disposable `DATABASE_URL`, a matching test-only `BETTER_AUTH_SECRET`, and optional `E2E_BASE_URL`. Existing e2e environment guards remain active. Example after setting those test-only values:

```sh
npx playwright test --config=playwright.frontend.config.ts
```

Coverage includes desktop geometry, internal overflow, keyboard sorting, saved density/columns, selection and focus return, filtered-empty recovery, narrow reflow, failed saves and retries, filter-changing optimistic edits, concurrent field focus, unsaved navigation, import cancellation and source URL cleanup.

The production compile also exposed pre-existing unsupported exports in Next route files. Reusable OAuth/cookie/budget helpers were moved into non-route modules without changing their implementations; GET/POST and existing contracts remain unchanged. A two-line request overload also satisfies Next’s generated validator while preserving no-request test callers and byte-identical emitted JavaScript; no mobile behavior or fallback changed.

The defect-class review retained server enforcement and existing mutations (C-2/C-4), integer-cent/date authorities (C-5), client/server separation verified by the build (C-8), and keyboard/dialog coverage (C-10). Newly found cases and prevention gaps are recorded in `DEFECT_LOG.md`.

## Boundaries

- Predeployment testing did not post production payments, send emails or write to external services. Existing permissions and server actions remain authoritative. The normal production deployment pipeline retains its existing migration and idempotent payer-alias checks.
- The synthetic source records have metadata but no production object-store files. Local upload previews were tested; historical source downloads and connected Gmail/QBO workflows need their normal integration environment.
- Native zoom uses an isolated temporary Chromium profile: 1366×768 outer size, 683×384 layout viewport, DPR 2 and visual viewport scale 1. User browser preferences were untouched.
- Record fields guard close, same-tab related links and real unload/refresh. Parent-managed SPA browser-history traversal remains outside that field guard.
- No mobile app files or release identifiers were changed. Narrow web checks are separate from a complete mobile-product audit.
