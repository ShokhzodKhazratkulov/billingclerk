# Exago (BillingClerk) — Pre-Launch Audit Findings

**Date:** 2026-07-05  ·  **Commit:** `ca55d3d`  ·  **Branch:** `rename/exago` (== main)
**Method:** two-round guided multi-agent audit (77 agents) → dedup → 3-vote adversarial verification. Every finding CONFIRMED; zero refuted.
**Baseline:** tsc 0 · eslint 0 (29 warnings) · vitest 529 passed · CI e2e wired.
**Read-only audit** — zero repo files modified. Fixes ship as gated PRs after triage.

## Verdict: CONDITIONAL GO

No Critical defects. **11 High · 15 Medium · 17 Low.** Live-verified: app connects to prod as non-bypass RLS role (`rls_app`, rolbypassrls=f) — tenant isolation is real at runtime. R2 presigned-only (IDOR not bucket-widened). Gating work = the 11 Highs, most latent multi-tenant landmines that fire on tenant #2.

| # | Sev | Location | Title |
|---|-----|----------|-------|
| 1 | High | `src/app/api/drivers/documents/route.ts:70` | Client-supplied DriverDocument.fileKey enables cross-tenant file-read IDOR (row-scope ≠ pointer-scope) |
| 2 | High | `src/app/api/invitations/route.ts:84` | Admin can invite a new OWNER via invite payload — privilege escalation around the members-route owner ceiling |
| 3 | High | `src/app/api/settings/route.ts:14` | Global AppConfig (platform secrets/model config) is gated only by same-org admin, not platform-superadmin — any tenant's admin can read/write every other tenant's shared config |
| 4 | High | `src/components/contact-book.tsx:76` | Contact Book bypasses the ['customers'] TanStack cache entirely, causing broker edits (including blocklist status) to go unseen elsewhere in the app |
| 5 | High | `src/components/billing-view.tsx:328` | Clearing a load's Due Date in the Billing table silently no-ops (edit is lost) |
| 6 | High | `src/lib/telegram/ingest.ts:120` | Bot-ingested load's gross rate silently becomes $0 on unparseable/invalid OCR extraction, bypassing the money validation boundary |
| 7 | High | `src/app/api/settlements/route.ts:386` | Settlement void-reversal + concurrent-claim + stale-draw paths have zero test coverage |
| 8 | High | `src/app/api/invoices/document/route.ts:59` | Invoice draft-guard (the exact predicate from a previously-shipped Iron-Law bug) has no regression test |
| 9 | High | `src/app/api/cron/billing/route.ts:65` | Unattended daily AR-dunning cron (day-bucketing, idempotency claim, broker-reminder grouping) has zero test coverage |
| 10 | High | `src/lib/qbo/client.ts:182` | Refresh-token rotation race: concurrent refreshes clobber each other and can permanently break the org's QBO connection |
| 11 | High | `src/components/settlements-section.tsx:204` | Settlement finalize/void also mutates DeductionPlan.appliedCents server-side, but the always-mounted Driver Deductions panel's cache is never invalidated, so it shows a stale remaining balance |
| 12 | Medium | `src/app/api/loads/route.ts:37` | GET /api/loads has no pagination cap — full-table dump with nested relations |
| 13 | Medium | `src/lib/qbo/invoice-sync.ts:82` | QBO invoice double-push: qboDocId check-then-act not atomic, no DB constraint, two concurrent callers |
| 14 | Medium | `src/app/api/settlements/route.ts:297` | Settlement double-finalize on a deductions-only statement double-draws the deduction plan and re-numbers |
| 15 | Medium | `src/lib/hooks/use-loads.ts:480` | useUpdateLoad's onError rollback uses a stale per-mutation snapshot that can clobber a sibling mutation's independent optimistic write |
| 16 | Medium | `src/app/api/invoices/document/route.ts:59` | Invoice "billed" predicate is a hand-copied literal array duplicated verbatim in two files (no shared constant) |
| 17 | Medium | `src/lib/validation.ts:111` | orgUpdateSchema (the fix for the logo cross-tenant IDOR) has no regression test asserting client-supplied logoKey is stripped |
| 18 | Medium | `e2e/axe.spec.ts:63` | Only 3 of 13 pages get real e2e coverage of any kind (10 pages including /reports, /jobs, /settings, /invoices/[loadId], /customers, /login, /accept-invite have zero asserting spec) |
| 19 | Medium | `src/app/api/invitations/validate/route.ts:20` | Invitation token-state logic (valid/used/expired/invalid) has zero test coverage and is unauthenticated |
| 20 | Medium | `src/lib/qbo/client.ts:103` | Token persistence is non-atomic: accessToken, refreshToken and expiresAt are written in three separate transactions |
| 21 | Medium | `src/lib/qbo/invoice-sync.ts:164` | Balance===0 read-back marks a Financials row Paid for any zero-balance QBO invoice — including voided/deleted/$0 invoices, without any payment |
| 22 | Medium | `src/lib/qbo/invoice-sync.ts:91` | No zero/negative amount guard before pushing to QBO — a $0 gross creates an invalid QBO line and a permanent qboStatus=Error retry loop |
| 23 | Medium | `src/lib/qbo/oauth-state.ts:11` | OAuth state has no expiry, nonce, or session binding — a leaked/replayable state lets an attacker bind their QBO company to a victim org (and forever, since orgId is the only signed input) |
| 24 | Medium | `src/lib/telegram/handlers.ts:87` | Telegram voice & text handlers call Gemini (transcribe/intent) inline with NO rate limit — only the document path is bounded |
| 25 | Medium | `src/components/settlements-section.tsx:204` | Settlement finalize/void PATCH mutates Load.settledOnSettlementId but never invalidates the shared [loads] query, leaving the dashboard driver-pay-owed KPI stale |
| 26 | Medium | `src/components/app-shell.tsx:468` | OpsStatusChip's own retry-job mutation duplicates use-jobs.ts's useRetryJob but only invalidates ['ops-status'], leaving the /jobs table showing a job as still Failed after a successful requeue |
| 27 | Low | `src/lib/validation.ts:157` | settlementCreateSchema.adjustments and settlementLinesSchema.lines arrays have no length cap |
| 28 | Low | `src/app/api/report-templates/route.ts:46` | GET/POST/DELETE on report-templates have no try/catch — inconsistent error envelope on unexpected failure |
| 29 | Low | `src/app/api/org/logo/route.ts:69` | Logo/upload content-type allowlist checks the client-supplied MIME string, not the actual file bytes — an SVG/HTML can be relabeled to bypass the documented anti-XSS exclusion |
| 30 | Low | `src/lib/telegram/bot.ts:146` | Telegram snooze callback is non-idempotent: due date advances 7 days per re-delivery/double-tap |
| 31 | Low | `src/components/billing-view.tsx:593` | Bulk CSV export hand-divides cents by 100 instead of calling toCSVDecimal |
| 32 | Low | `src/components/billing-view.tsx:321` | Due-date overdue chip uses hardcoded text-white instead of a theme foreground token |
| 33 | Low | `src/lib/storage.ts:58` | Storage keys use non-cryptographic Math.random() for their only unguessable component |
| 34 | Low | `src/app/api/org/logo/route.ts:69` | Logo type gate trusts client-declared MIME (file.type), not magic bytes |
| 35 | Low | `src/components/ui/data-table.tsx:224` | data-table.tsx is 1005 LOC — 67% over the ~600 LOC soft ceiling and not on the standards doc's already-acknowledged list |
| 36 | Low | `src/app/reports/page.tsx:170` | reports/page.tsx is 655 LOC, over the ~600 ceiling and not on the standards doc's acknowledged list |
| 37 | Low | `src/components/app-shell.tsx:94` | app-shell.tsx is 638 LOC, over the ~600 ceiling and not on the standards doc's acknowledged list |
| 38 | Low | `src/lib/money.ts:54` | toCSVDecimal (the money-in-CSV-export conversion) has zero unit test coverage |
| 39 | Low | `src/components/settlements-section.tsx:436` | Settlement adjustment amount re-implements toCents inline (bypasses money.ts single-truth); diverges from toCents on non-finite input |
| 40 | Low | `src/lib/qbo/invoice-sync.ts:98` | DocNumber set from BillingClerk invoiceNumber can collide inside the QBO company when multiple orgs share one realmId, causing pushes to fail |
| 41 | Low | `src/lib/telegram/ingest.ts:56` | getDriverMargin trusts OrgConfig margin without 0–100 range validation |
| 42 | Low | `src/lib/telegram/bot.ts:143` | paid/snooze inline-button callbacks report success even when updateMany matched 0 rows |
| 43 | Low | `src/lib/table-export.ts:1` | CSV formula/DDE injection: export does not neutralize leading =,+,-,@ |

---

## 1. [High] Client-supplied DriverDocument.fileKey enables cross-tenant file-read IDOR (row-scope ≠ pointer-scope)

- **Location:** `src/app/api/drivers/documents/route.ts:70`
- **Dimension:** tenancy-rls  ·  **Verdict:** CONFIRMED

**Failure scenario.** Two orgs exist. Attacker (admin/dispatcher in org-B) knows or guesses org-A's orgId (a cuid — leaked via any invoice link, error, or the deterministic storage prefix). They POST /api/drivers/documents with a driverId in their OWN org and fileKey='driver-docs/<orgA-id>/2026/07/<key>' (or 'org-branding/<orgA-id>/...', or '<orgA-id>/2026/07/...'). The create passes (driver is in org-B; the row is theirs). They then GET /api/drivers/documents/download?id=<theirDocId>: the download route does findFirst({where:{id,orgId:orgB}}) which SUCCEEDS (row is org-B's), then calls getDocumentUrl(doc.fileKey) — minting a presigned R2 URL for org-A's private object (license PDFs, rate-cons, logos). RLS/withOrg scoped the ROW, never the KEY. PATCH is equally exploitable: {id,expirationDate,...rest} spreads fileKey (line 102-105) into updateMany, so an attacker can repoint an existing doc's key to any org's object.

**Fix direction.** Stop trusting client fileKey: remove fileKey from driverDocumentCreate/UpdateSchema and have the upload route (drivers/documents/upload) persist the key itself server-side (as org/logo already does), OR validate on write/serve that fileKey.startsWith(`driver-docs/${org.orgId}/`). Same guard applies latently to Load.sourceDocumentKey (validation.ts:343) though it has no getDocumentUrl serve route today.

---

## 2. [High] Admin can invite a new OWNER via invite payload — privilege escalation around the members-route owner ceiling

- **Location:** `src/app/api/invitations/route.ts:84`
- **Dimension:** authz  ·  **Verdict:** CONFIRMED

**Failure scenario.** An admin (role='admin', NOT owner) sends POST /api/invitations {"email":"attacker@x.com","role":"owner"} directly (curl/devtools — the Settings UI dropdown hides 'owner', so this bypasses the UI's implied restriction). The route only gates requireRole(["admin"]) and does `const role = parsed.role || "dispatcher"` with no owner-ceiling check, so it persists an Invitation with role='owner'. On acceptance, provisionFromPendingInvite (src/lib/auth.ts:103) creates a UserOrganization with `role: invite.role` = owner. The admin has now minted a full owner in the org — an account they can control (invite to an email they own). This is the exact escalation the members route explicitly blocks: PUT/DELETE /api/members reject any owner-role change unless org.role==='owner' (members/route.ts:73-76,144-146). The invite path is an unguarded backdoor around that ceiling.

**Fix direction.** In the invitations POST route, reject/deny role==='owner' when org.role!=='owner' (mirror members/route.ts:73-76): `if (parsed.role === 'owner' && org.role !== 'owner') return 403`. Optionally narrow inviteSchema's role enum for the non-owner path, but the route-level check is the real gate.

---

## 3. [High] Global AppConfig (platform secrets/model config) is gated only by same-org admin, not platform-superadmin — any tenant's admin can read/write every other tenant's shared config

- **Location:** `src/app/api/settings/route.ts:14`
- **Dimension:** api-contract-b  ·  **Verdict:** CONFIRMED

**Failure scenario.** AppConfig has no orgId column (confirmed: prisma/schema.prisma:540-546) and docs/RLS_ACTIVATION.md:38-43 explicitly documents it as non-RLS-governed, 'protected at the app layer (requireRole / allowlist)'. requireRole(['admin']) (require-role.ts:22) only checks the caller is admin/owner OF THEIR OWN org — there is no superadmin/platform-admin concept anywhere in the codebase (grep confirms zero hits for superadmin/platformAdmin). The moment a second tenant org exists (the app already has multi-tenant fan-out logic in every cron route for this reason), that org's admin can: (1) POST /api/settings {key:'GEMINI_API_KEY', value:'<attacker key>'} and silently redirect/exfiltrate every OTHER org's AI parsing traffic through their own key, or corrupt it for everyone; (2) POST {key:'GEMINI_API_KEY', isSecret:false} then GET ?key=GEMINI_API_KEY to read the real platform key in plaintext (isSecret is client-supplied per settingSchema in validation.ts:458-462, and the GET route trusts the stored row's isSecret flag, route.ts:29); (3) flip MODEL_TIER platform-wide, affecting every org's AI cost/quality. Currently zero blast radius (live query confirms exactly one org, org_default, in prod) but it is a live landmine for the very next tenant onboarded, and the endpoint's own code comment (line 21-24) shows the authors were aware secret-leak was 'the worst hole in the app' for a different vector (raw value return) without closing this one.

**Fix direction.** Add a platform-superadmin gate (env allowlist of user emails/ids, or a dedicated Role) in front of /api/settings GET/POST instead of (or in addition to) per-org requireRole('admin'); or move truly-global keys (GEMINI_API_KEY, OPENROUTER_API_KEY) to env vars only and drop the DB write path.

---

## 4. [High] Contact Book bypasses the ['customers'] TanStack cache entirely, causing broker edits (including blocklist status) to go unseen elsewhere in the app

- **Location:** `src/components/contact-book.tsx:76`
- **Dimension:** frontend-state  ·  **Verdict:** CONFIRMED

**Failure scenario.** A dispatcher marks a broker 'Blocked' in Contact Book (raw fetch PATCH, local useState list). In the same session, another dispatcher opens the ingestion form (src/components/ingestion/load-review-form.tsx) to add a new load for that broker: the form's blocklist warning banner reads useCustomers() -> the ['customers'] TanStack Query cache, which Contact Book never invalidates. The cache is still serving the pre-block snapshot (up to 30s staleTime, or indefinitely if that screen was already mounted before the edit), so no BLOCKED banner/confirm appears and the load is booked without warning for a broker who may never pay. The reverse also holds: creating a load with a brand-new broker (useCreateLoad invalidates customersKey) doesn't refresh Contact Book's local list, so the new broker doesn't appear there without a manual reload.

**Fix direction.** Migrate contact-book.tsx onto the existing useCustomers/useCreateLoad-style query pattern (add useCreateCustomer/useUpdateCustomer/useDeleteCustomer hooks in use-loads.ts or a new use-customers.ts that invalidate customersKey), replacing the local useState(list) + raw fetch with useQuery(customersKey)/useMutation so every screen shares one cache.

---

## 5. [High] Clearing a load's Due Date in the Billing table silently no-ops (edit is lost)

- **Location:** `src/components/billing-view.tsx:328`
- **Dimension:** frontend-ui  ·  **Verdict:** CONFIRMED

**Failure scenario.** A user opens the Due Date DatePicker on a billing row and clicks the already-selected day to deselect it (react-day-picker single mode fires onSelect(undefined) on this gesture) or otherwise clears the field. The onChange handler at line 331 does `handleDueDateUpdate(load.id, v ?? "")`, sending dueDate: "" in the PATCH body. The API route (src/app/api/loads/route.ts:240) computes `calculatedDueDate = financials?.dueDate ? new Date(financials.dueDate) : undefined` - an empty string is falsy, so calculatedDueDate becomes undefined. That undefined flows into `financialsCommon.dueDate` (route.ts:335), and Prisma's `financials.upsert.update` treats an undefined field as "leave unchanged" - so the due date is NOT cleared server-side. The UI shows the field blank until the next refetch, then the stale old due date reappears, reading as a silently reverted/lost edit.

**Fix direction.** In billing-view.tsx's handleDueDateUpdate, send `dueDate: v || null` (not `v ?? ""`) so a real clear reaches the route as null; the route's `financials?.dueDate ?` check already treats `null` the same as `undefined` today, so also make the route write an explicit `null` when the caller sends null and it currently holds a due date, to actually clear the stored value.

---

## 6. [High] Bot-ingested load's gross rate silently becomes $0 on unparseable/invalid OCR extraction, bypassing the money validation boundary

- **Location:** `src/lib/telegram/ingest.ts:120`
- **Dimension:** silent-failures  ·  **Verdict:** CONFIRMED

**Failure scenario.** Telegram bot ingests a rate-con/dispatch sheet; the AI OCR extracts a grossRate that is garbage (e.g., a non-numeric string, negative number, or a shape that fails parsedDocumentSchema's `dollarish` refine in src/lib/validation.ts). parseDocument (src/lib/ai/parse-document.ts:248-249) calls parseLoose, which returns null on ANY validation failure; the code then falls back to the RAW unvalidated parsedData object rather than surfacing an error. ingestDocument then does `toCents(data.grossRate ?? 0)` (ingest.ts:120) — and toCents itself (src/lib/money.ts:30-35) silently returns 0 cents for any non-finite/unparseable input rather than throwing. The resulting grossCents=0 is finite and non-negative, so settle() (money.ts:127-128), whose only guard is `grossCents < 0 || !isFinite`, does NOT reject it. A Load + Financials row is created with grossRate=0, the IngestionJob is marked 'Done' (src/app/api/cron/process-jobs/route.ts:168) with no lastError, and needsReview is never set for this case (it's only set by the AI itself on hybrid-tier disagreement, never by validation failure). The owner sees a normal 'Done' job and a load silently worth $0 in the ledger, indistinguishable from a legitimate free load, feeding into revenue/AR reports understated with no trace of the failure.

**Fix direction.** In ingest.ts, don't fall back silently: if toCents(data.grossRate) yields 0 cents but data.grossRate was actually present/non-empty (garbage, not truly absent), throw (propagate to cron worker → Failed with lastError) instead of persisting a $0 load; also make parseDocument's validation-failure fallback set needsReview=true (or throw) instead of silently reusing the unvalidated raw object for money fields specifically.

---

## 7. [High] Settlement void-reversal + concurrent-claim + stale-draw paths have zero test coverage

- **Location:** `src/app/api/settlements/route.ts:386`
- **Dimension:** tests-gaps  ·  **Verdict:** CONFIRMED

**Failure scenario.** A void of a Finalized/Paid statement (line 386-424) reverses each deduction-plan draw via `nextApplied = appliedCents - line.amountCents` and reopens a Completed plan; the concurrent-claim guard (line 332-339) and the plan-overshoot pre-check (line 314-330) guard two real race conditions on money (double-settling a load, over-drawing a plan). None of this orchestration is unit tested, and e2e/settlement-statement.spec.ts only exercises the happy path (draft→finalize→statement) — it never calls PATCH with status Voided, never triggers the `claimed` 409, and never triggers the `staleDraw` 409. A regression in the void-reversal math (e.g. dropping the floor-at-0 guard, or re-running the reversal on a re-void) would ship silently. The route comment itself references a past adversarial-review finding ("Review finding N2") on this exact code, indicating it's known-delicate.

**Fix direction.** Add an e2e (or a route-level integration test with a real DB) that: (1) finalizes a statement with a plan draw, voids it, and asserts appliedCents reverts and the plan reopens; (2) drives the concurrent-claim 409 by settling the same load on two draft statements; (3) drives the staleDraw 409 by advancing a plan's appliedCents between draft-assembly and finalize.

---

## 8. [High] Invoice draft-guard (the exact predicate from a previously-shipped Iron-Law bug) has no regression test

- **Location:** `src/app/api/invoices/document/route.ts:59`
- **Dimension:** tests-gaps  ·  **Verdict:** CONFIRMED

**Failure scenario.** The `billed` predicate (`Boolean(fin.invoiceNumber) || BILLED_STATUSES.includes(fin.invoiceStatus)`) is the fix for a real shipped bug: guessable-URL navigation to a Pending (un-invoiced) load's document view would otherwise render a full print-ready invoice. If a future edit to invoiceStatus values, BILLED_STATUSES, or the OR-condition regresses this (e.g. someone 'simplifies' it back to an invoiceNumber-only check, which the memory notes shows would 404 every real invoice on the live data shape), nothing catches it — there is no unit test file for invoice-document route logic, and no e2e spec ever navigates to /invoices/[loadId] or calls GET /api/invoices/document.

**Fix direction.** Extract the `billed` predicate into a small tested function in src/lib/invoice-document.ts (mirroring billing-view's predicate, per the code comment), and add a unit test asserting: Pending+null invoiceNumber -> not billed (404 case); status=Paid with NULL invoiceNumber -> billed (the real prod data shape). Add one e2e hitting /invoices/[loadId] for a billed vs a pending load.

---

## 9. [High] Unattended daily AR-dunning cron (day-bucketing, idempotency claim, broker-reminder grouping) has zero test coverage

- **Location:** `src/app/api/cron/billing/route.ts:65`
- **Dimension:** tests-gaps  ·  **Verdict:** CONFIRMED

**Failure scenario.** runOrgBilling (lines 65-224) computes days-to-due bucketing (red/PAST DUE, red/DUE TODAY, yellow ≤33d, green), the claim-then-send idempotency insert, and groups past-due loads into per-broker email reminders — all inline in the route, none of it extracted to a tested lib function. A regression in the day-math (e.g. an off-by-one in `daysLeft = dueDay - todayDay`) would silently mis-bucket every org's AR digest and could either spam or silently stop dunning past-due brokers with no test catching it before prod. This runs unattended daily against real customer emails.

**Fix direction.** Extract the day-bucketing (`daysLeft` classification) and the per-broker reminder-grouping into src/lib/billing-cron.ts, unit test the bucketing boundaries (daysLeft = -1, 0, 3, 4) and the email-grouping-by-broker logic, matching the process-jobs/backoffMs precedent.

---

## 10. [High] Refresh-token rotation race: concurrent refreshes clobber each other and can permanently break the org's QBO connection

- **Location:** `src/lib/qbo/client.ts:182`
- **Dimension:** qbo-internals  ·  **Verdict:** CONFIRMED

**Failure scenario.** Intuit rotates the refresh token on EVERY refresh and invalidates the previous one (~24h grace, single-use in practice). getValidAccessToken() has no lock/mutex: when the access token is expired, any two overlapping QBO operations both hit line 182 (`Date.now() < expiresAt` false), both call refreshTokens(orgId, refreshToken) at line 186 with the SAME stored refresh token, and each gets a DIFFERENT new refresh_token back. storeTokens then races — whichever writes last wins, and its refresh_token may be the one Intuit already invalidated by the other call. Overlap is reachable in prod: the daily sync cron's push loop can run while a user hits createInvoice() (invoice.ts:164 pushes outside the cron), or the push phase and syncPaymentsFromQbo phase interleave for the same org. Result: the org's stored refresh token becomes invalid, every subsequent qboFetch 400s on refresh, and the connection stays dead until the owner manually re-consents.

**Fix direction.** Serialize refresh per org: acquire a short advisory/DB lock (e.g. Postgres pg_advisory_xact_lock keyed on hash(orgId,'qbo_refresh')) or a single-flight in-process guard before refreshing; re-read the token inside the lock and only refresh if still expired (double-checked). On refresh, tolerate Intuit's grace by retrying once with the previous refresh token on 400. Persist the three token fields atomically (see separate finding).

---

## 11. [High] Settlement finalize/void also mutates DeductionPlan.appliedCents server-side, but the always-mounted Driver Deductions panel's cache is never invalidated, so it shows a stale remaining balance

- **Location:** `src/components/settlements-section.tsx:204`
- **Dimension:** settlements-rawfetch-frontend  ·  **Verdict:** CONFIRMED

**Failure scenario.** The Driver Deductions Sheet (DeductionManager) is unconditionally mounted inside settlements-section.tsx (lines 541-545; only its `open` prop toggles visibility), so its useDeductionPlans(driverId) query (src/lib/hooks/use-deductions.ts:107-116) stays cached for the whole settlements session. Owner opens Driver Deductions, sees Plan X has e.g. $340 remaining, closes it, then Finalizes a Draft statement for that driver that draws an installment off Plan X (src/app/api/settlements/route.ts:314-330,364-373 commits appliedCents += draw). Reopening Driver Deductions in the same session shows the same cached, now-stale appliedCents/remaining-balance -- nothing outside use-deductions.ts's own mutation hooks invalidates deductionPlansKey -- until the 30s staleTime lapses or focus changes, so the owner can act on a wrong remaining-balance figure. Same staleness in reverse on Void, which reverses the draw (route.ts:399-424).

**Fix direction.** After a successful Finalize/Void transition in settlements-section.tsx, also invalidate the deduction-plan (and recurring-deduction) query families. Cleanest fix: move settlement create/transition onto real useMutation hooks whose onSuccess owns invalidation of loadsKey, deductionPlansKey, and recurringDeductionsKey together.

---

## 12. [Medium] GET /api/loads has no pagination cap — full-table dump with nested relations

- **Location:** `src/app/api/loads/route.ts:37`
- **Dimension:** api-contract-a  ·  **Verdict:** CONFIRMED

**Failure scenario.** Every dashboard/table load calls GET /api/loads, which runs `tx.load.findMany({ where: { orgId }, include: { financials, driver, customer } })` with no `take`/`skip`. Live DB currently has 1271 Load rows for this org (verified via psql: `SELECT count(*) FROM "Load"` = 1271); every one of those rows plus its joined Financials/Driver/Customer scalar fields is serialized into a single JSON response on every page load. As load volume keeps growing (it's an actively-ingested ledger), response size and DB/memory cost grow unbounded with no cap, unlike /api/reports/run which was deliberately capped at 5000 rows for the same underlying table. There is no `?page=`/`?take=` param on this route at all, so the UI has no way to ask for less.

**Fix direction.** Add a take/cursor-pagination param (default page size, e.g. 200-500) to GET /api/loads, or at minimum a hard ROW_CAP + truncated flag mirroring reports/run's pattern, and have the client request pages.

---

## 13. [Medium] QBO invoice double-push: qboDocId check-then-act not atomic, no DB constraint, two concurrent callers

- **Location:** `src/lib/qbo/invoice-sync.ts:82`
- **Dimension:** concurrency-idempotency  ·  **Verdict:** CONFIRMED

**Failure scenario.** pushInvoiceToQbo has TWO concurrent callers: the user-facing invoice-generation path (src/lib/invoice.ts:164, fired synchronously after createInvoice wins its claim) and the daily sync-qbo cron (src/app/api/cron/sync-qbo/route.ts:75, which selects Financials where invoiceStatus='Invoiced' AND qboDocId=null). If both run for the same Financials row within the same window, each reads fin.qboDocId=null in its OWN withOrg tx (line 73-84), each POSTs to QBO OUTSIDE any tx (line 109), creating TWO QuickBooks invoices, then each writes back qboDocId (line 115-120, last-writer-wins). The customer is billed twice in QBO and one QBO invoice is orphaned (its Id never stored). There is no unique constraint on Financials.qboDocId and no atomic claim (e.g. updateMany where qboDocId=null) guarding the push — the check and the act are in separate transactions straddling a network call.

**Fix direction.** Before POSTing, atomically claim the row: `updateMany where {id, qboDocId:null}` setting a sentinel/lock (or add @@unique on qboDocId + insert-then-post); only the winner (count=1) proceeds to POST. Alternatively pass a QBO idempotency key / RequestId so a duplicate POST is deduped server-side.

---

## 14. [Medium] Settlement double-finalize on a deductions-only statement double-draws the deduction plan and re-numbers

- **Location:** `src/app/api/settlements/route.ts:297`
- **Dimension:** concurrency-idempotency  ·  **Verdict:** CONFIRMED

**Failure scenario.** Two concurrent PATCH {id,status:'Finalized'} for the SAME settlement id (two admin tabs/users, or a retried request — the client single-flight guard at settlements-section.tsx:200 is per-tab only). Both read current.status='Draft' at line 281, BEFORE the Driver FOR UPDATE lock at line 306. The lock serializes them, but there is NO re-read of the settlement's own status after acquiring the lock, so the second caller proceeds on its stale 'Draft' snapshot. For a statement with load lines the claim guard (line 335-339, loads now settledOnSettlementId!=null) aborts the second run — but that guard is entirely SKIPPED when loadIds.length===0 (deductions-only statement, line 332). The plan overshoot pre-check (line 322 drawWouldOvershoot) only fires if appliedCents+draw>total, so on any multi-installment plan with remaining balance the second finalize passes it and applies the SAME installment a second time (line 364-373 appliedCents += draw again), and re-stamps statementNumber (line 350-357 recount now yields a second number). Result: the driver's deduction plan is advanced two installments from one statement (paper double-withholding) and the statement is double-numbered.

**Fix direction.** After the FOR UPDATE lock, re-read the settlement's status inside the tx and bail (409) if it is no longer 'Draft'; or run the finalize updateMany as a conditional claim `where {id, status:'Draft'}` and treat count=0 as a lost race, so plan draws/statementNumber apply exactly once.

---

## 15. [Medium] useUpdateLoad's onError rollback uses a stale per-mutation snapshot that can clobber a sibling mutation's independent optimistic write

- **Location:** `src/lib/hooks/use-loads.ts:480`
- **Dimension:** frontend-state  ·  **Verdict:** CONFIRMED

**Failure scenario.** A dispatcher drags card A then, before A's PUT resolves, immediately drags a different card B on the Week Board (or edits two different rows' status inline on the dispatch table) -- both calls go through the same useUpdateLoad() instance with no mutation serialization. onMutate for B snapshots the cache AFTER A's optimistic write is already applied. If A's request then fails (network blip, RLS deny, validation 400) while B has already optimistically applied (or even already succeeded and invalidated), A's onError does qc.setQueryData(loadsKey, ctx.prev) using A's PRE-A-and-PRE-B snapshot -- silently reverting B's change in the UI too, even though B's mutation never errored. The user sees B's edit vanish with no toast explaining why.

**Fix direction.** Scope the rollback to only the mutated row (e.g. `qc.setQueryData(loadsKey, (cur) => cur?.map(l => l.id === vars.id ? (ctx.before ?? l) : l))`) instead of restoring the entire list snapshot, so one mutation's failure can't undo a sibling row's independent change.

---

## 16. [Medium] Invoice "billed" predicate is a hand-copied literal array duplicated verbatim in two files (no shared constant)

- **Location:** `src/app/api/invoices/document/route.ts:59`
- **Dimension:** consistency-structure  ·  **Verdict:** CONFIRMED

**Failure scenario.** The exact same array `["Invoiced", "Sent", "Overdue", "Paid"]` is independently typed in src/app/api/invoices/document/route.ts:59 and src/components/billing-view.tsx:392, each combined with its own `Boolean(invoiceNumber) ||` check. The document route's own comment (line 54-55) explicitly asserts "The billed predicate MUST match billing-view's exactly" — i.e. the code itself documents that these two copies must never drift, yet nothing enforces it. If a future status is added (e.g. a "PartiallyPaid" or "Disputed" state) and only one array is updated, one of two failures happens silently: (a) billing-view shows a load as "Billed" with a working "View invoice" link that then 404s from the document route (array missing the new status there), or (b) the document route serves a full print-ready invoice PDF for a load billing-view still shows as unbilled/Pending — an AR-integrity hazard the code comment itself is trying to prevent.

**Fix direction.** Extract `isBilledInvoiceStatus` (or `BILLED_STATUSES`) into src/lib/invoice.ts (which both files already have proximity to, being the invoice-domain lib) and import it from both the API route and billing-view.tsx, mirroring the money.ts/date-utils.ts single-authority pattern this repo already follows elsewhere.

---

## 17. [Medium] orgUpdateSchema (the fix for the logo cross-tenant IDOR) has no regression test asserting client-supplied logoKey is stripped

- **Location:** `src/lib/validation.ts:111`
- **Dimension:** tests-gaps  ·  **Verdict:** CONFIRMED

**Failure scenario.** A prior adversarial review found that accepting a client-supplied `logoKey` in the org-patch schema is a cross-tenant IDOR (any org could point its own row at another org's stored object and read it via GET /api/org/logo). The fix was to omit logoKey from orgUpdateSchema entirely. There is no test asserting `orgUpdateSchema.parse({..., logoKey: "documents/org-branding/OTHER_ORG/x"})` strips the field. A future 'convenience' edit re-adding logoKey to this schema (e.g. to let the UI set it directly, or via a lazy `.passthrough()`) would silently reopen the IDOR with zero test failure.

**Fix direction.** Add a unit test in validation.test.ts: `expect(orgUpdateSchema.parse({name:"x", logoKey:"evil"})).not.toHaveProperty("logoKey")` (zod strips unknown keys by default) plus a comment tying it to the IDOR history, so any future schema change that accidentally re-admits logoKey fails loudly.

---

## 18. [Medium] Only 3 of 13 pages get real e2e coverage of any kind (10 pages including /reports, /jobs, /settings, /invoices/[loadId], /customers, /login, /accept-invite have zero asserting spec)

- **Location:** `e2e/axe.spec.ts:63`
- **Dimension:** tests-gaps  ·  **Verdict:** CONFIRMED

**Failure scenario.** axe.spec.ts (the only accessibility gate) covers just `/`, `/dispatch`, `/billing`. e2e/dark-qa.helper.spec.ts lists /reports, /settings, /login as routes, but that spec is explicitly a non-asserting screenshot tool gated behind DARK_QA=1 and skipped by default in normal CI runs — it makes zero assertions and does not fail on breakage. contact-delete.spec.ts briefly visits /customers for one delete flow. Net result: /reports, /jobs, /invoices/[loadId], /settings (full page, only a tab deep-link is checked in billing.spec.ts), /accept-invite, /onboarding, and /login have no real functional or accessibility e2e assertion at all. A regression that breaks the Reports page or the Jobs page (e.g. a client-side exception on mount) would not be caught by any automated test before prod.

**Fix direction.** Add axe.spec.ts entries (or a minimal separate smoke spec) for /reports, /jobs, /settings, and /invoices/[loadId] at minimum — pages that render real user-facing money/AR/document data and currently have zero safety net.

---

## 19. [Medium] Invitation token-state logic (valid/used/expired/invalid) has zero test coverage and is unauthenticated

- **Location:** `src/app/api/invitations/validate/route.ts:20`
- **Dimension:** tests-gaps  ·  **Verdict:** CONFIRMED

**Failure scenario.** This route is deliberately unauthenticated (pre-signup) and decides whether an invite token is valid/used/expired/invalid — the gate the accept-invite flow relies on before letting someone into an org. No unit test exercises the four branches (not-found, accepted, expired, valid), and no e2e spec ever visits /accept-invite or calls this endpoint. A regression (e.g. an inverted expiresAt comparison, or a missing acceptedAt check) that lets an already-used or expired token report 'valid' would be a real auth-adjacent defect that ships with zero warning.

**Fix direction.** Add a unit test file exercising the 4 branches against a mocked prisma.invitation.findUnique (not-found -> invalid, acceptedAt set -> used, expiresAt in past -> expired, otherwise -> valid), and one e2e spec visiting /accept-invite with a seeded valid token.

---

## 20. [Medium] Token persistence is non-atomic: accessToken, refreshToken and expiresAt are written in three separate transactions

- **Location:** `src/lib/qbo/client.ts:103`
- **Dimension:** qbo-internals  ·  **Verdict:** CONFIRMED

**Failure scenario.** storeTokens() calls setOrgConfig three times (lines 103-105), and each setOrgConfig opens its OWN withOrg transaction (org-config.ts:29-42). The three writes are not atomic. If two refreshes interleave, or the process is killed / the DB write fails between calls, the org can end up with an accessToken from response A but an expiresAt (and/or refreshToken) from response B — e.g. a token string that doesn't match its stored expiry, or an access token paired with a refresh token from a different, now-invalidated response. getValidAccessToken then trusts a mismatched (token, expiresAt) pair: it may treat a dead token as fresh (skip refresh, then every qboFetch 401s) or store a refresh token that no longer works.

**Fix direction.** Write the three (or four) QBO_KEYS rows in a single withOrg transaction — either add a setOrgConfigMany(orgId, entries[], tx) that upserts all rows in one tx, or thread a tx into storeTokens. Combined with a per-org refresh lock this makes the (access, refresh, expiry) triple consistent.

---

## 21. [Medium] Balance===0 read-back marks a Financials row Paid for any zero-balance QBO invoice — including voided/deleted/$0 invoices, without any payment

- **Location:** `src/lib/qbo/invoice-sync.ts:164`
- **Dimension:** qbo-internals  ·  **Verdict:** CONFIRMED

**Failure scenario.** syncPaymentsFromQbo reads only res.Invoice.Balance and, on `balance === 0` (line 164), stamps paidDate=now + invoiceStatus='Paid'. A QBO invoice can have Balance 0 for reasons other than being paid: it was voided in QBO (voided invoices report Balance 0), it was a $0.00 invoice (see the zero-gross finding — grossRate 0 pushes an Amount 0 invoice), or it was credit-memo'd to zero. In all these BillingClerk flips the load to Paid with a fabricated paidDate, corrupting AR/DSO analytics and hiding an uncollected invoice. There is no cross-check of QBO's TotalAmt or a Payment/LinkedTxn, and no check that the invoice still exists (a 404 is caught and skipped, but a returned voided invoice with Balance 0 is treated as paid).

**Fix direction.** Require evidence of actual payment before marking Paid: check that Invoice.TotalAmt > 0 AND Invoice.Balance === 0 AND (ideally) a LinkedTxn of type Payment exists; skip voided invoices. At minimum guard `res.Invoice.TotalAmt > 0 && res.Invoice.Balance === 0`. Consider tolerating float residue with a cents comparison (Math.round(Balance*100) === 0).

---

## 22. [Medium] No zero/negative amount guard before pushing to QBO — a $0 gross creates an invalid QBO line and a permanent qboStatus=Error retry loop

- **Location:** `src/lib/qbo/invoice-sync.ts:91`
- **Dimension:** qbo-internals  ·  **Verdict:** CONFIRMED

**Failure scenario.** amount = toDollars(fin.grossRate) is sent as the line Amount with no floor (line 91, used at 103). grossRate can legitimately be 0 in this system — the round-1 telegram-OCR bug silently sets gross $0 on bad OCR. When such a load is invoiced (createInvoice flips status to Invoiced) and pushed, QBO rejects a SalesItemLineDetail with Amount <= 0 (business validation), so qboFetch throws, the row is marked qboStatus='Error', and the daily cron re-selects it (invoiceStatus='Invoiced', qboDocId null) and re-fails forever — a stuck error that never self-resolves and pollutes captureError. If grossRate were ever negative it would push a negative invoice.

**Fix direction.** Before pushing, guard `if (amount <= 0) { mark qboStatus='Skipped'/'Error' with a clear message and return ok:false, skipped:true }` so the cron stops retrying, or refuse to invoice a $0 gross upstream. Also add an explicit ItemRef to the SalesItemLineDetail (currently empty {}) since QBO requires an Item reference for SalesItemLineDetail.

---

## 23. [Medium] OAuth state has no expiry, nonce, or session binding — a leaked/replayable state lets an attacker bind their QBO company to a victim org (and forever, since orgId is the only signed input)

- **Location:** `src/lib/qbo/oauth-state.ts:11`
- **Dimension:** qbo-internals  ·  **Verdict:** CONFIRMED

**Failure scenario.** signState(orgId) HMACs ONLY the orgId (line 13) with no timestamp and no nonce, so the signed state for a given org is a constant, non-expiring bearer value. verifyState (callback, route.ts:40) trusts it as the sole tenancy anchor with 'No requireOrgSession here'. Two consequences: (1) Replay/lack of freshness — a state captured once (referer leak, proxy log, browser history, shared screen) is valid indefinitely; an attacker who obtains a victim org's state and completes an Intuit consent with THEIR OWN QuickBooks company will POST code+their realmId+victim-state to the callback, and exchangeCodeForTokens binds the attacker's QBO tokens/realmId onto the victim org — subsequent invoice syncs push the victim's invoices into the attacker's QuickBooks (cross-tenant data exposure). (2) No CSRF binding to the initiating session means the callback cannot confirm the same user who started the flow is finishing it. The HMAC only stops orgId tampering, not replay or company-swap.

**Fix direction.** Include a short TTL and a random nonce in the signed payload (e.g. sign `${orgId}.${expEpoch}.${nonce}` and reject when expired), and bind the flow to the initiator: store the nonce (or the whole state) in the initiating user's session/an HttpOnly cookie at connect time and require it to match at callback. Verifying an authenticated owner/admin session on the callback (or requiring the cookie) closes the company-swap/replay path.

---

## 24. [Medium] Telegram voice & text handlers call Gemini (transcribe/intent) inline with NO rate limit — only the document path is bounded

- **Location:** `src/lib/telegram/handlers.ts:87`
- **Dimension:** infra-runtime-live  ·  **Verdict:** CONFIRMED

**Failure scenario.** An allowlisted Telegram sender (or a Telegram update-replay storm) fires voice memos and/or plain text messages at the bot. handleDocument (line 36) gates the AI-spend upload bucket via checkRateLimit("upload", ctx.orgId), but handleVoice (line 87→ transcribeAudio + extractIntent at lines 99/105) and handleText (line 113→ extractIntent at line 120) call the same Gemini/AI models with no checkRateLimit and no input-length cap (extractIntent input is uncapped, up to Telegram's 4096-char text). Both are wired live in bot.ts:167-168 (bot.on("message:voice", handleVoice) / bot.on("message:text", handleText)). Result: uncapped Gemini transcription + intent-extraction spend on two of the three ingest surfaces, defeating the per-org AI-spend ceiling the limiter exists to enforce.

**Fix direction.** Add `const rl = await checkRateLimit("upload", ctx.orgId); if (!rl.ok) { await ctx.reply(...); return; }` at the top of handleVoice and handleText (mirroring handleDocument line 36) before any transcribeAudio/extractIntent call, and cap the text length passed to extractIntent (e.g. text.slice(0, 2000)) so a single message can't balloon token spend.

---

## 25. [Medium] Settlement finalize/void PATCH mutates Load.settledOnSettlementId but never invalidates the shared [loads] query, leaving the dashboard driver-pay-owed KPI stale

- **Location:** `src/components/settlements-section.tsx:204`
- **Dimension:** settlements-rawfetch-frontend  ·  **Verdict:** CONFIRMED

**Failure scenario.** Owner is on the Home dashboard (src/app/page.tsx), which shows 'Driver pay pending' computed by pendingDriverPay(loads) in src/lib/dashboard-metrics.ts:127-131 (filters loads on !settledOnSettlementId), fed by useLoads(). On Settlements they Finalize a Draft statement -> PATCH /api/settlements sets Load.settledOnSettlementId for every load line (src/app/api/settlements/route.ts:332-346). settlements-section.tsx's transition() (lines 197-222) only calls loadHistory(), a raw fetch against its own /api/settlements GET; it never invalidates loadsKey. Any page reading useLoads() (Home dashboard, dispatch board, billing view) keeps showing those loads as still owed/unsettled until the global 30s staleTime elapses or the tab regains focus. Same gap on Void, which releases the loads back (route.ts:390-393).

**Fix direction.** In settlements-section.tsx's transition() success path, also invalidate loadsKey (import from use-loads) alongside loadHistory(); longer-term, migrate the settlement fetch/mutations onto real useMutation/useQuery hooks so invalidation can't be forgotten at future call sites.

---

## 26. [Medium] OpsStatusChip's own retry-job mutation duplicates use-jobs.ts's useRetryJob but only invalidates ['ops-status'], leaving the /jobs table showing a job as still Failed after a successful requeue

- **Location:** `src/components/app-shell.tsx:468`
- **Dimension:** settlements-rawfetch-frontend  ·  **Verdict:** CONFIRMED

**Failure scenario.** User on /jobs (src/app/jobs/page.tsx, backed by useJobs()/jobsKey=['jobs'] with staleTime 20s and refetchInterval 30s, src/lib/hooks/use-jobs.ts:41-53) sees a Failed job. From the header OpsStatusChip popover (visible on every page including /jobs) they click Retry. app-shell.tsx's inline retry mutation (lines 468-484) POSTs /api/jobs/retry successfully, but its onSuccess only invalidates ['ops-status'] (line 481) -- never jobsKey. The /jobs table keeps showing the row as Failed for up to ~20-30s even though the server already requeued it to Pending. This is a second, independent client implementation of the same endpoint that use-jobs.ts's useRetryJob already wires correctly.

---

## 27. [Low] settlementCreateSchema.adjustments and settlementLinesSchema.lines arrays have no length cap

- **Location:** `src/lib/validation.ts:157`
- **Dimension:** api-contract-a  ·  **Verdict:** CONFIRMED

**Failure scenario.** POST /api/settlements accepts `adjustments: z.array({...}).optional().default([])` (validation.ts:157-166) and PUT /api/settlements (settlementLinesSchema.lines, validation.ts:288-298) accepts an unbounded array of line objects, unlike the sibling emails/phones arrays on customerCreateSchema which are explicitly .max(10) (validation.ts:199-200). An authenticated admin/accountant-role caller (or a buggy client) could submit an array with tens of thousands of adjustment/line entries in one request, each persisted via tx.settlementLine.createMany (settlements/route.ts:513-522) with no size guard, causing a large synchronous DB write and a bloated settlement document.

**Fix direction.** Add .max(N) (e.g. 200) to both arrays, matching the pattern already used for emails/phones.

---

## 28. [Low] GET/POST/DELETE on report-templates have no try/catch — inconsistent error envelope on unexpected failure

- **Location:** `src/app/api/report-templates/route.ts:46`
- **Dimension:** api-contract-a  ·  **Verdict:** CONFIRMED

**Failure scenario.** Every sibling business route (loads, settlements, customers, drivers, deduction-plans, recurring-deductions, search, analytics/revenue) wraps its DB work in try/catch, calls captureError for Sentry visibility, and returns a generic {error:...} JSON 500. report-templates/route.ts has no try/catch in any of GET/POST/DELETE — an unexpected Prisma error propagates unhandled to Next.js's default error handler instead of the app's consistent JSON envelope, and is invisible to Sentry (no captureError call anywhere in the file) even though every other route in this audit's scope reports failures there.

**Fix direction.** Wrap the GET/POST/DELETE bodies in try/catch with captureError(error, {scope:'api.report-templates.<verb>'}) and a generic JSON 500, matching every sibling route's pattern.

---

## 29. [Low] Logo/upload content-type allowlist checks the client-supplied MIME string, not the actual file bytes — an SVG/HTML can be relabeled to bypass the documented anti-XSS exclusion

- **Location:** `src/app/api/org/logo/route.ts:69`
- **Dimension:** api-contract-b  ·  **Verdict:** CONFIRMED

**Failure scenario.** The route's own comment (line 47-48) says SVG is 'deliberately EXCLUDED: an uploaded SVG served inline is a stored-XSS vector,' but the guard is `ALLOWED_TYPES.includes(file.type)` where file.type is the client-set FormData part Content-Type header — trivially spoofable. An attacker can upload an .svg/.html payload with the multipart Content-Type set to image/png; it passes the check, gets stored in R2 with ContentType:'image/png' (storage.ts:66), and is later served back via a signed/public URL. Actual exploitability depends on whether any consumer (browser image tag, PDF renderer) trusts/sniffs content over the declared header, which is not verified in this review, but the documented threat model is undermined by a bypassable check.

**Fix direction.** Validate actual file signature (magic bytes) server-side, not just the client-declared MIME string, before accepting the upload.

---

## 30. [Low] Telegram snooze callback is non-idempotent: due date advances 7 days per re-delivery/double-tap

- **Location:** `src/lib/telegram/bot.ts:146`
- **Dimension:** concurrency-idempotency  ·  **Verdict:** CONFIRMED

**Failure scenario.** The overdue-card 'Snooze 7d' inline button handler reads the current Financials.dueDate and adds 7 days (line 150-153). It has no idempotency key on the Telegram callback_query update (unlike document ingest, which dedups on IngestionJob.updateId @unique). Telegram re-delivers a callback_query when our ack is slow, and the handler does its DB write (line 153) BEFORE answering the callback (line 156). A re-delivery — or a fast double-tap before editMessageText (line 157) swaps out the buttons — runs the read-add-write again, so the load's due date is pushed +14d (or more) instead of +7d. Impact: due-date drift skews AR aging and dunning timing for that load. No money loss, no cross-tenant exposure.

**Fix direction.** Make snooze idempotent — e.g. compute the new due date from a stable anchor (original dueDate stored once) rather than the mutable current value, or record the processed callback update_id and skip replays, mirroring the IngestionJob.updateId pattern.

---

## 31. [Low] Bulk CSV export hand-divides cents by 100 instead of calling toCSVDecimal

- **Location:** `src/components/billing-view.tsx:593`
- **Dimension:** frontend-ui  ·  **Verdict:** CONFIRMED

**Failure scenario.** A user selects rows in Billing and clicks "Export selected." The CSV writer at line 589-595 builds `(l.financials?.grossRate ?? 0) / 100` directly instead of using the sanctioned `toCSVDecimal` helper the same file already imports and uses for the column-level CSV export (lines 287, 301). For a gross rate ending in a value like 4170 cents, this emits "41.7" instead of the canonical "41.70", and it bypasses the single documented cents-to-decimal conversion point money.ts's own docstring calls out ("the ONE sanctioned cents→decimal-string conversion outside formatUSD; never hand-roll /100").

**Fix direction.** Replace `(l.financials?.grossRate ?? 0) / 100` with `toCSVDecimal(l.financials?.grossRate)` at line 593 to match the column export's own convention and the money.ts single-source-of-truth rule.

---

## 32. [Low] Due-date overdue chip uses hardcoded text-white instead of a theme foreground token

- **Location:** `src/components/billing-view.tsx:321`
- **Dimension:** frontend-ui  ·  **Verdict:** CONFIRMED

**Failure scenario.** An overdue load's due-date chip renders `bg-destructive text-white`. In dark mode, --destructive resolves to a notably lighter/brighter red (oklch L=0.704) than in light mode (L=0.555, globals.css:35 vs :258), so white text sits on a lighter red background in dark mode than in light mode, reducing contrast versus what the same white-on-red combination gives in light mode. No `--destructive-foreground` token exists anywhere in globals.css to reach for instead, so this isn't a case of an available token being ignored, but it is the only spot in the scoped files using a literal text-white/bg-white/text-black/bg-black color instead of a token, and it sits directly on the money-adjacent due-date chip.

**Fix direction.** Define a `--destructive-foreground` token (or reuse an existing light-on-dark pairing) tuned per-theme and swap `text-white` for that token so the pairing is guaranteed to meet contrast in both themes, the same way other status chips in this codebase use paired bg-x/text-x tokens (e.g. bg-success-bg/text-success).

---

## 33. [Low] Storage keys use non-cryptographic Math.random() for their only unguessable component

- **Location:** `src/lib/storage.ts:58`
- **Dimension:** integrations  ·  **Verdict:** CONFIRMED

**Failure scenario.** putDocument builds `documents/${datePrefix}/${rand}-${safeName}` where rand = Math.random().toString(36).slice(2,10). The orgId, date, and (often predictable) filename are all guessable, so the 8-char Math.random() suffix is the sole entropy protecting a key from being reconstructed by another tenant. Math.random() is not a CSPRNG; an attacker who observes several keys from their own uploads can narrow the generator state, making a target key (needed to exploit the fileKey IDOR above) more predictable than intended.

**Fix direction.** Use crypto.randomBytes(...).toString('hex') (or crypto.randomUUID()) for the key's random segment instead of Math.random().

---

## 34. [Low] Logo type gate trusts client-declared MIME (file.type), not magic bytes

- **Location:** `src/app/api/org/logo/route.ts:69`
- **Dimension:** integrations  ·  **Verdict:** CONFIRMED

**Failure scenario.** The upload accepts/rejects on file.type from the multipart part, which the uploader fully controls in a hand-crafted request. An attacker (owner/admin) can send SVG/HTML bytes while declaring file.type='image/png'; the bytes are stored with ContentType='image/png' and later served via a 302 to the R2 object. Because the stored/served content-type is a raster image type, browsers will not sniff it as HTML, so inline stored-XSS via the <img>-loaded logo is not directly exploitable — but the SVG-exclusion the comment relies on is enforced only by a string match on an attacker-controlled field, so the defense is weaker than it reads.

**Fix direction.** Validate the leading magic bytes server-side (PNG/JPEG/WebP signatures) and derive the stored ContentType from the sniffed type, not from the client-declared file.type; reject on mismatch.

---

## 35. [Low] data-table.tsx is 1005 LOC — 67% over the ~600 LOC soft ceiling and not on the standards doc's already-acknowledged list

- **Location:** `src/components/ui/data-table.tsx:224`
- **Dimension:** consistency-structure  ·  **Verdict:** CONFIRMED

**Failure scenario.** This is the shared TanStack Table primitive (`DataTable<T>`) used across billing, dispatch, settlements, and reports tables. Unlike dispatch-board/billing-view/settings (explicitly named as known debt in docs/ENGINEERING_STANDARDS.md line 42-43), this file is not called out, so it's likely grown past the ceiling since that doc was written and could get missed in the tracked cleanup. Being a shared primitive, continued growth here risks becoming a change-everything-breaks-everything bottleneck faster than a leaf component would.

**Fix direction.** Split sticky-header/virtualization wiring and selection-column logic into their own hooks (e.g. `use-table-persisted-state.ts`, `use-sticky-columns.ts`) alongside the existing standalone helpers, leaving DataTable itself as composition.

---

## 36. [Low] reports/page.tsx is 655 LOC, over the ~600 ceiling and not on the standards doc's acknowledged list

- **Location:** `src/app/reports/page.tsx:170`
- **Dimension:** consistency-structure  ·  **Verdict:** CONFIRMED

**Failure scenario.** Same soft-ceiling overage pattern as data-table.tsx: not among the three files (dispatch-board, billing-view, settings) the engineering standards doc names as known debt to split before the next feature, so it may be silently accumulating more logic under the assumption it's already clean.

**Fix direction.** Lift report-builder state/handlers into a `use-reports-page.ts` hook or split filter-panel / results-table into sibling components, per the doc's own "lift a sub-component, extract a hook" guidance.

---

## 37. [Low] app-shell.tsx is 638 LOC, over the ~600 ceiling and not on the standards doc's acknowledged list

- **Location:** `src/components/app-shell.tsx:94`
- **Dimension:** consistency-structure  ·  **Verdict:** CONFIRMED

**Failure scenario.** Same pattern as the two files above — a global shell component (nav, route gating, command palette wiring) growing past the soft ceiling without being on the tracked-debt list, risking silent accumulation.

**Fix direction.** Extract route-permission-gating logic (the `allowed`/ungated-route check block) and nav-item config into a separate module, leaving AppShell as layout composition.

---

## 38. [Low] toCSVDecimal (the money-in-CSV-export conversion) has zero unit test coverage

- **Location:** `src/lib/money.ts:54`
- **Dimension:** tests-gaps  ·  **Verdict:** CONFIRMED

**Failure scenario.** toCSVDecimal is the sanctioned cents→decimal-string conversion used in 4 CSV-export paths (billing-view, drill-down-drawer, settlements-section, customers-section) for real financial exports (receivables, carrier pay, payables, AR aging, lifetime revenue). It has no direct test, unlike every other function in money.ts. A regression (e.g. accidentally using toFixed(2) on a non-cents value, or losing the null-coalesce) would silently corrupt exported financial CSVs with no test failure.

**Fix direction.** Add a describe("toCSVDecimal") block to money.test.ts covering: a whole-dollar value (100000 -> "1000.00"), a value needing 2-decimal padding (150 -> "1.50"), zero, and null/undefined -> "0.00".

---

## 39. [Low] Settlement adjustment amount re-implements toCents inline (bypasses money.ts single-truth); diverges from toCents on non-finite input

- **Location:** `src/components/settlements-section.tsx:436`
- **Dimension:** money-boundary  ·  **Verdict:** CONFIRMED

**Failure scenario.** The manual deduction/advance amount input converts dollars→cents with `Math.round(parseFloat(e.target.value || "0") * 100)` instead of money.ts `toCents`. On a non-finite value this yields `Math.round(parseFloat("abc")*100) = Math.round(NaN) = NaN`, which is written into the adjustment's `amountCents` state — whereas `toCents("abc")` returns a guarded 0. In practice the field is `type=number` (the browser hands back "" for invalid entry, so parseFloat("0")=0) AND the API schema (`settlementCreateSchema.adjustments[].amountCents = z.number().int().nonnegative()`) rejects NaN with a 400, so a NaN cannot reach the ledger; the concrete impact is a spurious client-side 400 on the pathological input plus a divergence from the AGENTS.md 'never re-implement money formulas outside money.ts' rule. Reads also hand-roll `a.amountCents / 100` (line 435) for the display value rather than a money.ts helper.

**Fix direction.** Import and call money.ts: `amountCents: toCents(e.target.value)` (toCents already parses the string, applies the one rounding policy, and returns 0 for non-finite input), and render the value via a money.ts cents→dollars helper (toDollars) instead of the inline `/100`. This restores the single-source-of-truth invariant and removes the NaN divergence.

---

## 40. [Low] DocNumber set from BillingClerk invoiceNumber can collide inside the QBO company when multiple orgs share one realmId, causing pushes to fail

- **Location:** `src/lib/qbo/invoice-sync.ts:98`
- **Dimension:** qbo-internals  ·  **Verdict:** CONFIRMED

**Failure scenario.** The invoice payload sets DocNumber to fin.invoiceNumber (line 98). Invoice numbers are unique per BillingClerk org (schema @@unique([orgId, invoiceNumber])) with a per-org monthly counter (invoice.ts:82), but QBO enforces DocNumber uniqueness per QuickBooks COMPANY (realmId), and QBO connections are bound per-org via OAuth where two different BillingClerk orgs could legitimately connect the SAME QuickBooks company (realmId). Two orgs each generating INV-202607-0001 would push the same DocNumber into one realm; QBO rejects the duplicate (when 'Warn if duplicate' / custom transaction numbers enforce uniqueness), so the second org's push fails and loops as qboStatus=Error.

**Fix direction.** Either omit DocNumber and let QBO auto-number, or namespace it per org, or enforce that a realmId can be bound to at most one BillingClerk org at connect time (reject a callback whose realmId is already claimed by another org).

---

## 41. [Low] getDriverMargin trusts OrgConfig margin without 0–100 range validation

- **Location:** `src/lib/telegram/ingest.ts:56`
- **Dimension:** telegram-money-authz  ·  **Verdict:** PLAUSIBLE

**Failure scenario.** An owner (or admin via the AppConfig/OrgConfig write surface) sets OrgConfig key 'default_company_keep' to '0'. On the next bot document ingest, getDriverMargin() returns 0 (parseFloat('0')=0 is finite), so settle(grossCents, 0) takes the no-margin branch and books driverPay=0 / netProfit=100% of gross — silently making the company keep the entire load with zero driver pay, instead of hitting the intended 70% fallback. A value like '-5' or '150' instead throws MoneyError inside settle(), which the cron worker turns into a Failed job, so that bot-ingested load never lands (the doc looks dropped to the dispatcher).

**Fix direction.** Validate the parsed margin against the settle() contract before use: treat NaN AND out-of-[1,100] (or <0/>100) as 'not configured' and fall through to defaultCompanyKeep(). e.g. `return Number.isFinite(parsed) && parsed > 0 && parsed <= 100 ? parsed : defaultCompanyKeep("Company Driver");` so a stray 0/negative/oversize config can neither silently zero-out driver pay nor Fail every ingest.

---

## 42. [Low] paid/snooze inline-button callbacks report success even when updateMany matched 0 rows

- **Location:** `src/lib/telegram/bot.ts:143`
- **Dimension:** telegram-money-authz  ·  **Verdict:** CONFIRMED

**Failure scenario.** A dispatcher scrolls back to an old /overdue card in Telegram chat history for a load that was since deleted, re-numbered, or already paid, and taps 'Mark paid' (or 'Snooze 7d'). The callback runs updateMany({where:{loadId, orgId}}) which matches 0 rows, but the handler unconditionally answers 'Marked paid ✅' and edits the message to '✅ Marked paid — load <id>.' The user believes an invoice was marked paid / snoozed when nothing changed — a false confirmation that can mask a real unpaid/overdue invoice.

**Fix direction.** Capture the updateMany result and branch on count: if count===0, answer with '⚠️ That load is no longer overdue (or was removed).' and skip the success editMessageText; only claim success when count>0. (Applies to both the paid: and snooze: callbacks.)

---

## 43. [Low] CSV formula/DDE injection: export does not neutralize leading =,+,-,@

- **Location:** `src/lib/table-export.ts:1`
- **Dimension:** critic-export  ·  **Verdict:** CONFIRMED

**Failure scenario.** Attacker-influenceable string columns (customerName/origin/destination/driver.name, settable via Telegram-parsed rate-con) flow through csvEscape unmodified; a value like =HYPERLINK(...) executes as a formula when the .csv is opened in Excel/Sheets (after the native macro warning). Self-tenant only, not cross-tenant.

**Fix direction.** Prefix a value that starts with = + - @ (tab/CR too) with a leading apostrophe or space in csvEscape, before RFC-4180 quoting.

---
