# P4 — Invoice lifecycle + billing home (Codex implementation prompt)

Phase 4 of the UX overhaul: the billing persona's home, shaped by real car-haul
tester feedback (`docs/feedback/TESTER_FEEDBACK_2026-07.md` § Billing — read it
first) plus the audit's invoice-lifecycle items (`docs/UX_AUDIT.md`). Billing
today is one DataTable (`src/components/billing-view.tsx`, "Weekly Billing" tab
+ Customers tab). The tester wants a three-section payments picture with
drag-driven status changes and per-item follow-up actions. This is a MONEY
surface — the adversarial review bar is at its highest; expect every claim to
be re-measured.

## Hard rules (P1–P3 lineage — all in force)

1. Branch `p4-invoice-lifecycle` off latest `main`. NEVER push/merge to `main`,
   never deploy, never read/write `.env*` or secrets. Branch auto-push via the
   user's hook is sanctioned; `main` is not.
2. One conventional commit per task, in order.
3. **ZERO schema changes. ZERO migrations.** Every task below works off stored
   fields that already exist. If you believe a task needs a column, STOP that
   task and flag it in the report instead of migrating.
4. Full local gates before reporting (CI dead — these ARE the gate):
   `npm run lint && npm run check:loc && npx tsc --noEmit && npx vitest run && npm run build`
5. House law (P1's only misses were ignoring existing helpers — check FIRST):
   money = integer cents via `money.ts` (`formatUSD` at render only); day math
   via `date-utils.ts` `dayNumberUTC` — never local-zone Date; `withOrg` +
   orgId on every query; `requireOrgSession`/`requireRole` (owner bypasses —
   `require-role.ts`); zod in `validation.ts` + `parseOr400`, every string
   bounded; `captureError`; `logAction` awaited in-tx on writes; `await`
   (never `void`) notify/email calls; `useMutation` + key invalidation with
   rollback-snapshot optimistic updates (C-4); status/permission rules
   enforced SERVER-side, UI is display only (C-2); no server imports reachable
   from client modules (C-8 — split `-shared.ts` vocabulary files exactly like
   P3's `automation-prefs-shared.ts`); check `docs/DEFECT_LOG.md` classes
   before finishing each task.
6. Drag interactions keep the existing accessibility bar: dnd-kit
   PointerSensor 5px activation (click still opens the row/drawer),
   KeyboardSensor + announcements for every new drag behavior (the week board
   and kanban are the reference implementations).

## Invoice-status ground truth (do not fight it)

- `src/lib/invoice-status.ts`: `INVOICE_STATUSES = Pending|Invoiced|Sent|
  Overdue|Paid`; `CLIENT_SETTABLE_INVOICE_STATUSES` excludes `Overdue`
  (agent/cron-derived, mirrors the DB CHECK constraint — a client can never
  write it). `isBilled`, `BILLED_UNPAID_INVOICE_STATUSES` exist.
- The governed `PUT /api/loads` already enforces: Paid transition requires
  `paidAmountCents`, `paidDate` stamped/cleared server-side append-once,
  `invoicedAt` append-once, settled-load edit guard. Route through it — do
  NOT build a parallel status writer.
- `src/components/mark-paid-dialog.tsx` is the confirm+amount+date gate for
  Paid transitions; billing-view already opens it prefilled (`markPaidFor`).

## Tasks (in order)

### 1. `src/lib/billing-sections.ts` — pure classifier (client-safe)
Three buckets from stored fields only (no new state):
- **Upcoming Payments** — billed (`isBilled`) and unpaid, not `Overdue`, and
  dueDate is today-or-future or absent.
- **Action Required** — `Overdue` status, OR billed-unpaid with dueDate past
  (dayNumberUTC compare), OR `needsReview` flagged. Each row carries a
  `requiredAction` reason string (the tester's "Required Action" column).
- **Recently Paid** — `Paid`, ordered `paidDate` desc, windowed to the last
  30 days (constant, documented; older Paid rows stay on the Weekly Billing
  table — say so in a muted footnote, no silent cap).
All date math `dayNumberUTC`; all sums integer cents. Full unit tests: bucket
boundaries (due today, due yesterday, no dueDate, paid 30/31 days ago),
needsReview overlap (a row appears in exactly ONE bucket — precedence
documented), cents totals.

### 2. Payments board UI — new tab in `billing-view.tsx`
Third tab "Payments" beside Weekly Billing and Customers (deep-linkable
tab+search state pattern already in the file — extend it, don't fork it).
Three sections stacked (or 3-column ≥xl), each with count + cents total in
the header. Rows show: Payer (customer), Amount (`formatUSD`), Invoice Due
Date, Payment Status badge, Required Action (Action-Required section only).
Click opens the existing load drawer (same handler the table uses). Loading /
error / empty states per house `query-state.tsx` patterns.

### 3. Drag between sections = governed status change
dnd-kit with the rule-6 accessibility bar. The ONLY meaningful drop today:
- Any unpaid section → **Recently Paid**: do NOT mutate directly — open
  `MarkPaidDialog` prefilled (exact `markPaidFor` pattern); the dialog's
  confirm fires the existing governed PUT. Cancel = card snaps back.
- Every other cross-section drop is invalid (Overdue is derived, not
  settable): snap back + toast naming the rule ("Overdue clears itself when
  the invoice is paid or the due date changes"). The section model must make
  this legible, not silently no-op.
Tests: drop→dialog wiring, cancel snap-back, invalid-drop toast, no direct
status write from the drag layer (C-2: the server rule is the authority).

### 4. `POST /api/invoices/resend` — manual invoice re-send
Mirror P3's statement-send pattern EXACTLY (`src/lib/statement-resend.ts`
claim + `recordStatementDeliverySuccess` success-ledger + client
`requestId: crypto.randomUUID()` — read all three P3 pieces first):
`{loadId, requestId}` zod-validated, `requireRole(["admin","accountant"])`,
claim dedupe via NotificationLog unique key, then reuse
`sendInvoiceEmail(orgId, loadId)` (`src/lib/invoice-email.ts`). NON-NEGOTIABLE:
its `emailSource === "parsed"` block (C-2 — OCR-seeded broker emails never
auto-receive mail) must remain in the send path; a resend of a parsed-email
customer returns a clean 422 telling the user to confirm the address in the
Contact Book. Success ledger row + awaited in-tx `logAction`
(`invoice.resend`). Surface on Action-Required + Upcoming rows: "Send
reminder" button + "Last sent: date" from the ledger. Tests: claim replay
(same requestId = one send), parsed-email 422 before any claim, role denial,
ledger row shape.

### 5. Log-call + review-issue actions (Action Required rows)
- **Log call**: small dialog — bounded note (zod ≤500) + optional outcome
  select `promise-to-pay (date)` / `dispute` / `no-answer`. Persists as an
  awaited in-tx `logAction` (`invoice.call.log`, changes carry note+outcome).
  If outcome is promise/dispute AND you can create the AR-agent's pause
  record cleanly: `ArFollowUp` (schema.prisma:1398 — customer-level
  promise/dispute-hold that pauses the dunning ladder) is created today only
  by the agent's reply path — READ `src/lib/ar-agent/reply-decide.ts` first
  and reuse its creation logic for a manual hold. If that path is too
  entangled to reuse safely, ship note-only logging and FLAG the follow-up
  gap in your report — do not hand-roll a second ArFollowUp writer.
- **Review issue**: for needsReview rows, link/button into the existing
  needs-review flow (`load-review-alert.tsx` / the load drawer) — no new
  backend.
Tests: note bounds, audit row shape, role denial; ArFollowUp path (if built):
kind/pausedUntil semantics match reply-decide's, cross-org denial.

### 6. `POST /api/invoices/void` — revert-to-Pending with reason
True `Voided` status would change the DB CHECK constraint — OUT OF SCOPE.
Ship the lean version: `{loadId, reason}` (reason required, zod ≤300),
`requireRole(["admin","accountant"])`, server-enforced from-status
`Invoiced|Sent|Overdue` ONLY (never Paid — Paid rows must go through the
existing un-pay path first; never Pending — nothing to void), sets
`invoiceStatus: "Pending"` in-tx with awaited `logAction` (`invoice.void`,
changes carry the reason + prior status). `invoicedAt` append-once semantics
stay untouched (document why in a comment). UI: "Revert invoice" in the row
menu/drawer with `useConfirm` naming load number + consequence ("goes back to
un-billed; delivered-not-billed will pick it up"). Tests: from-status matrix
(each of the 5 statuses), missing reason 400, role denial, audit carries
reason, org scope.

### 7. needsReview confirm echo-back (P1 review follow-up, MEDIUM)
The confirm server route already snapshots `confirmedVin` +
`confirmedGrossRateCents` into the audit (`src/app/api/loads/[id]/review/
route.ts`). The UI half is missing: wherever review-confirm is triggered
(`load-review-alert.tsx` + the needs-review queue), the confirm dialog must
DISPLAY the values being confirmed — `formatUSD(grossRate)` + VIN — so the
human is attesting to numbers they can see, not a blind "Confirm". Tests:
dialog renders both values; confirm still posts to the same route.

### 8. Status-change history on billing rows
Tester: "full status-change history with who/when". AuditLog + the drawer's
lazy `HistorySection` already exist, and `GET /api/audit` exists — reuse, do
not build a new store. Billing row action "History" opens the load drawer
scrolled/expanded to history, OR a popover listing the last N invoice-status
audit entries (who, when, from→to) fetched lazily on open. Pick the cheaper
one that reuses the existing audit read path; say which and why. Tests:
lazy-fetch gating, render shape.

## Out of scope — do NOT touch
POD/eBOL attachment (no inspection-PDF renderer exists; it is its own future
phase). `Voided` as a DB status / any CHECK-constraint change. Order/Vehicle
entities, split loads (P6). Reports (P5). Loadboard (P3, shipped). Dunning
cron cadence/semantics, QBO sync semantics, `vercel.json`. Any prod data or
deploy. Anything requiring a migration.

## Report format
Per task: commit SHA, files, verified behavior (test names + counts),
deviations + reasoning, anything left open (esp. task 5's ArFollowUp call and
task 8's chosen surface). Then full gate output. Do not merge/push main/deploy.
