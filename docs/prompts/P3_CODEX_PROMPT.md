# P3 — Dispatcher/driver loop + loadboard feedback (Codex implementation prompt)

Phase 3 of the UX overhaul, EXPANDED by real car-haul tester feedback
(`docs/feedback/TESTER_FEEDBACK_2026-07.md` — read it first). Two sources:
audit items #16-#20 (`docs/UX_AUDIT.md` §A4) + the tester's loadboard demands.
The loadboard already exists and is good (`dispatch-week-board.tsx` = driver
lanes × Mon-Sun week grid, `dispatch-board-kanban.tsx` = status×driver kanban,
both @dnd-kit with keyboard/SR support) — most of this is refinement, not
greenfield. Read both board files fully before touching them.

## Hard rules (P1/P2 lineage — all in force)

1. Branch `p3-dispatch-loop` off latest `main`. NEVER push/merge to `main`,
   never deploy, never read/write `.env*` or secrets. Branch auto-push via the
   user's hook is sanctioned; `main` is not.
2. One conventional commit per task, in order.
3. Schema: this phase gets EXACTLY ONE migration (task 2). Create it with
   `npx prisma migrate dev --create-only` — NEVER apply it to any database;
   the gatekeeper applies at merge. No other schema changes.
4. Full local gates before reporting (CI dead — these ARE the gate):
   `npm run lint && npm run check:loc && npx tsc --noEmit && npx vitest run && npm run build`
5. House law (P1's only misses were ignoring existing helpers — check FIRST):
   money = integer cents via `money.ts`; day math via `date-utils.ts`
   (`dayNumberUTC` is the board's single authority — never local-zone Date);
   `withOrg` + orgId on every query; `requireOrgSession`/`requireRole`; zod in
   `validation.ts` + `parseOr400`; `captureError`; `logAction` awaited in-tx on
   writes; `await` (never `void`) on notify calls; `csvEscape` on exports;
   `useMutation` + key invalidation (C-4); status/permission rules enforced
   SERVER-side, UI is display only (C-2); no server imports in client modules
   (C-8); check `docs/DEFECT_LOG.md` classes before finishing each task.
6. Board interactions must keep the existing accessibility bar: dnd-kit
   PointerSensor 5px activation (click still opens drawer), KeyboardSensor +
   announcements for every new drag behavior.

## Tasks

### 1. Loadboard driver roster management (tester) — zero schema
Today every active driver gets a lane (`useDrivers` roster). Add a curated
board roster stored as ONE AppConfig row (`loadboard_roster:${orgId}`, JSON
array of driverIds; absent row = "all active" so existing orgs see no change)
— follow the `src/lib/delivery-prefs.ts` AppConfig pattern exactly, server-only
lib + GET/PATCH API (`requireRole(["owner","admin","dispatcher"])` on write,
audited).
UI on the week board header: "Manage drivers" opens a dialog with a searchable
driver list (checkboxes, alphabetical). Removing a driver from the board NEVER
touches the Driver row or their loads; if the driver has loads in the VISIBLE
week, confirm first (`useConfirm`) with the count. Lanes render alphabetically
by name (verify current order; fix if not). Drivers hidden from the roster but
holding loads in the visible week STILL get a lane (data must never vanish —
existing inactive-driver rule, keep it). Tests: default-all semantics, persist
round-trip, hidden-with-loads lane survival, role denial.

### 2. THE migration (create-only)
One migration adding:
- `Load.boardPosition Int?` — manual pickup-sequence order within a
  (driver, pickup-day) cell.
- `Load.delayReason String?` + `Load.delayedAt DateTime?` — delay flag (#17).
- `LoadCheckin.lat`/`lng` → nullable + `LoadCheckin.source String @default("gps")`
  — phone check-ins have no coordinates (#20). Update every existing read of
  lat/lng to tolerate null (find ALL call sites first).
Comment-documented string union for `source`: `"gps" | "phone"`. No Prisma
enums. Schema comments explain each field's owner feature.

### 3. Intra-cell load ordering (tester)
Within a week-board cell (one driver, one day), cards order by `boardPosition`
(nulls last, then entry order = createdAt). Drag within a cell reorders;
position badges (1, 2, 3…) render on cards when a cell has >1 load and
renumber automatically after every reorder/move/removal. Order persists
(server PATCH: org-scoped bulk position write, zod-validated, audited — design
the endpoint so one drag = one request, not N). Moving a card to another
cell/driver appends it at the end of the target cell. New loads append. The
ENTIRE card is the drag handle on both boards — verify and fix anywhere the
grab area is smaller than the card (tester: "not only from the bottom").
Tests: renumber-on-reorder, cross-cell append, persistence, org scope.

### 4. Unassigned styling + stronger status signals (tester, owner-adjusted)
- The Unassigned lane STAYS pinned LAST — the owner re-confirmed this call
  2026-07-15, overruling the tester's move-to-top ask. Do NOT reorder lanes.
  Instead make the lane impossible to miss where it is: warning treatment
  (red/amber border) on unassigned cards, and an unassigned-count chip in the
  board header that scrolls/jumps to the lane on click.
- Add a status dropdown directly on the week-board card (Pending / In Transit /
  Delivered — Cancelled stays drawer-only with confirm, task 8) routing through
  the EXISTING governed load PATCH. Keep the click-vs-drag distinction working.
- Amplify the undelivered signal: a load past its pickup day and not Delivered
  gets a visibly stronger treatment than today's left-edge accent strip
  (border + icon, not color alone — SR text too). Tester: "current
  highlighting is too weak."
Tests: status-change writes through the governed path; styling logic unit-tested.

### 5. New-load placement + the "disappearing load" bug (tester — BUG first)
Tester reports newly created loads sometimes vanish after save. REPRODUCE
BEFORE FIXING — likely: a null or out-of-visible-week `pickupDate` places the
card on no visible cell (week grid shows only 7 days; `dayNumberUTC` match).
Then fix so the invariant holds: a load created from the currently open week
view ALWAYS appears immediately —
- null pickupDate → Unassigned holding area of the OPEN week (define holding
  area to include undated loads, not only unassigned-driver loads — document).
- pickupDate in another week → success toast carries a "View in week of X"
  jump link (do NOT silently switch the dispatcher's week).
- Cache invalidation on create already exists (`useCreateLoad` invalidates
  ['loads']) — verify no refresh is needed end-to-end.
Write the reproduction as a test. Log the bug + root cause in
`docs/DEFECT_LOG.md` (with the "why didn't our process catch this" line).

### 6. TMA in-transit action (#16)
Drivers can deliver (`/api/tma/deliver`) but never mark a load picked
up/in-transit. New `POST /api/tma/start {loadId}` mirroring the deliver route
EXACTLY (requireTma, ownership via findFirst {id, orgId, driverId}, Pending →
InTransit only, audited, `await notifyOperatorDriverEvent(orgId, loadId,
"Picked up / in transit")`). TMA load screen gets the action button (mirror
the deliver button's placement/pattern). Tests: ownership denial, wrong-status
409, notify awaited.

### 7. Delay status + reason (#17)
NOT a new Load.status (the status CHECK constraint stays untouched). A
delayed load = `delayReason` set. Dispatcher (web drawer) and driver (TMA) can
mark a load delayed with a required short reason (zod, bounded length) and
clear it; both write through one org-scoped endpoint, audited. TMA path
notifies the operator (awaited). Board/kanban cards show a compact delay
indicator + reason on hover/drawer. Delivering a load clears the delay flag
server-side. Tests: set/clear, clear-on-deliver, role/ownership, TMA notify.

### 8. Cancel confirm (#19) + phone check-in (#20)
- Cancel: every web surface that can set status Cancelled gets a `useConfirm`
  gate stating the load number + that billing stops. Server already validates
  transitions — this is the UI guard only (server rule unchanged).
- Phone check-in: dispatcher records "driver called in" on a load — creates a
  LoadCheckin with `source: "phone"`, null coords, and an optional note (add a
  `note String?` to the SAME migration in task 2 if you need it — decide and
  document). Renders in the existing check-in timeline with a phone icon.
  Throttle rule stays. Tests: phone checkin write, timeline render logic,
  gps-null tolerance everywhere LoadCheckin is read.

### 9. Duplicate load — prefill only (tester, scoped)
"Duplicate" action on the load drawer/card: opens the existing New Load flow
(`ingestion-sidebar.tsx` prefill mechanism — extend it) with every copyable
field prefilled (customer, route, vehicle, rates, terms, driver) and dates/
status/documents BLANK. This is the shallow copy. The tester's
duplicate-with-shared-Order-ID (grouped total pay, split across drivers) is
**P6 — explicitly out of scope**; do not model Order IDs here.

### 10. Send driver statement from the weekly summary (tester)
Week board driver-lane weekly summary gets "Send statement": opens/links the
driver's settlement statement flow for that period (settlement statement page
+ `sendStatementEmail` + `claimStatementResend` all exist — reuse). Add a
TELEGRAM delivery channel: if the driver has a linked Telegram chat
(`src/lib/telegram/send-driver.ts` / `notify-driver.ts` plumbing), offer
Email / Telegram choice; Telegram send delivers the statement PDF/link with
`protect_content` if the house pattern uses it — read the existing driver
send helpers first. Preview = the existing statement page (link before send).
Record channel + timestamp via the existing NotificationLog claim pattern and
show "last sent: date · channel" in the summary. NEVER send for Draft/Voided
settlements (`isStatementDeliverable` exists — reuse). Tests: channel claim
dedupe, deliverability gate, no-telegram-linked fallback to email-only.

### 11–14. Automations toggles
Execute `docs/prompts/AUTOMATIONS_CODEX_PROMPT.md` tasks 1–4 verbatim as four
commits on THIS branch (skip its branch-creation instruction). Its rules are
a subset of these.

## Out of scope — do NOT touch
Order/Vehicle entities, shared Order IDs, split loads (P6). Billing swim-lane
dashboard (P4). Invoice send/void/POD (P4). Reports (P5). `billing`/
`process-jobs`/`retention`/`sync-qbo` crons. vercel.json. Cadences.
`RECON_AGENT_ENABLED` env semantics. Any prod data or deploy.

## Report format
Per task: commit SHA, files, verified behavior (test names + counts),
deviations + reasoning, anything left open. Bug report for task 5 (root cause
+ DEFECT_LOG entry). Then full gate output. Do not merge/push main/deploy.
