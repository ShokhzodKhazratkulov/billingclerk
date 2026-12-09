# BillingClerk Bot Roadmap

Scope: the Telegram bot surface (`src/lib/telegram/`, `src/lib/ai/`,
`/api/telegram`, `/api/cron/billing`). Target operator: a **5–10 truck**
car-haul carrier owner who is also the dispatcher and the bookkeeper, living in
Telegram from the cab. Prioritization derived from a car-haul best-practice
use-case audit (2026-06-28).

## Current bot surface (baseline)

Four verbs today:
1. **Rate-con / dispatch-sheet ingestion** — photo/file → Gemini Vision parse →
   `Load` + `Financials` (Pending), original persisted to R2.
2. **Voice-memo intake** — transcribe → `extractIntent` → `executeIntent`.
3. **Status change** — text "mark load X delivered" → `UPDATE_STATUS`.
4. **Weekly report** — text → `GET_REPORT` (7-day gross/net/count).

Plus `/start` + `/help` (greeting), and a daily 08:00 AR-dunning email cron.

This is the **AI-ingestion wedge** done well, attached to an almost-empty house:
the bot captures loads beautifully and does little with them afterward.

---

## NOW — quick wins for 5–10 trucks (build plan)

All seven are **BOT-NATIVE or BOT-ASSIST**, reuse data we already capture, and
need no driver app or external integration. The owner's real pain at this scale
is cash flow: *what do I still need to bill, and who owes me.* Effort: XS (<1h),
S (~half day), M (~1–2 days).

### Dependency order

```
QW5 (command menu)  ─┐
QW7 (per-load margin)─┼─ independent, ship any order
QW1 (unbilled alert) ─┤
QW4 (NL queries)     ─┘
QW1 ──► QW2 (daily digest aggregates QW1 + overdue + stuck)
QW3 (overdue push) ──► QW2 (digest reuses its one-tap actions)
QW6 (invoicing) ── standalone keystone; QW1's "unbilled" precision improves once
                   invoiceStatus is actually driven by it
```
Recommended sequence: **QW5 → QW1 → QW3 → QW4 → QW2 → QW7 → QW6.**
(Cheap discoverability + cash-flow alerts first; invoicing — the one real
feature build — last so the alert surface is already proven.)

---

### QW5 — Command menu + richer /help  ·  [BOT-NATIVE] · XS
**What:** register `setMyCommands` so `/start /help /today /unbilled /overdue
/report` appear in Telegram's menu UI; expand `/help` to list the new verbs.
**Why:** discoverability. The missing `/start` made the bot look dead once
already. Zero-cost trust win.
**Build:**
- New `scripts/set-commands.ts` (mirror `scripts/set-webhook.ts`): call
  `bot.api.setMyCommands([...])`. Run once after deploy; re-run when verbs change.
- Extend the `HELP` constant in `src/lib/telegram/bot.ts`.
- Register the command handlers as they land (see each QW).
**Schema:** none. **Intent:** none (commands, not NL).
**Done when:** typing `/` in the bot shows the menu; `/help` lists every verb.

### QW1 — Unbilled alert  ·  [BOT-NATIVE] · S
**What:** `/unbilled` → list loads `status="Delivered"` with
`financials.invoiceStatus` in (`Pending`,null) — "3 loads delivered, not
invoiced, $5,200". The #1 cash leak at this scale.
**Build:**
- New `src/lib/telegram/reports.ts :: unbilledReport()` — Prisma query
  `Load where status=Delivered AND financials.invoiceStatus != 'Invoiced'`,
  sum `grossRate`, `formatUSD`.
- `bot.command("unbilled", …)` in `bot.ts`.
**Schema:** none (uses existing `invoiceStatus`). **Intent:** add to QW4.
**Done when:** delivered-but-unbilled loads list with a total; empty state reads
"✅ Nothing unbilled."

### QW3 — Overdue push with one-tap actions  ·  [BOT-ASSIST] · S
**What:** move dunning from email into the bot with inline buttons. `/overdue`
(and the daily cron) → past-due invoices, each with **[Remind broker] [Mark
paid] [Snooze]** inline keyboard.
**Build:**
- `reports.ts :: overdueReport()` — `Financials where invoiceStatus='Invoiced'
  AND dueDate < now AND paidDate is null`.
- grammY `InlineKeyboard`; `bot.callbackQuery(/^mark_paid:(.+)$/, …)` sets
  `paidDate=now, invoiceStatus='Paid'`; `^snooze:` bumps `dueDate`; `^remind:`
  fires the existing email path.
- Wire the same keyboard into `/api/cron/billing` so the 08:00 push is
  actionable, not just informational.
- **Gotcha (from prior debt):** `answerCallbackQuery` must NOT be deferred past
  the handler return on serverless (cl-assist learning) — call it inline.
**Schema:** none. **Intent:** add `/overdue` to QW4.
**Done when:** an overdue invoice arrives with working Mark-paid / Snooze /
Remind buttons; tapping Mark-paid flips it and it leaves the list.

### QW4 — Natural-language money queries  ·  [BOT-NATIVE] · M
**What:** "how much did I make this week", "is invoice 308 paid", "status of
load 4821", "what's unbilled". Extend intent extraction beyond the two it knows.
**Build:**
- Extend `Intent` in `src/lib/ai/intent.ts`: add intents `GET_UNBILLED`,
  `GET_OVERDUE`, `LOOKUP_LOAD`, `LOOKUP_INVOICE`, `GET_TODAY`, and a
  `date_range` field (`{from,to}` ISO or a keyword like "this_week").
- Update the Gemini prompt's JSON contract + the post-parse allow-list switch.
- Route new intents in `executeIntent` to `reports.ts` functions (shared with
  the slash-commands — commands and NL hit the same code).
- Date parsing: accept "this week / last month / June 1–15 / last quarter";
  resolve to a `{gte,lte}` window in one helper `resolveRange()`.
**Schema:** none. **Intent:** the core of this QW.
**Done when:** the four example phrasings each return the right answer; an
unknown query still hits the friendly fallback.

### QW2 — Daily action digest  ·  [BOT-NATIVE] · S (after QW1+QW3)
**What:** replace the bare dunning email with a single morning "what needs you
today" card: overdue invoices (QW3), delivered-but-unbilled (QW1), stuck loads
(delivered-status missing, or in-transit past expected). One owner, one to-do.
**Build:**
- `reports.ts :: dailyDigest()` composes `overdueReport` + `unbilledReport` +
  `stuckLoads()` (status != Delivered AND pickupDate older than N days).
- Push via the bot (Telegram message to each allowlisted id / the owner chat),
  not email — he lives in Telegram. Keep email as fallback if bot push fails.
- Reuse QW3 inline buttons inside the digest.
**Schema:** none. **Intent:** add `/today` + `GET_TODAY`.
**Done when:** 08:00 push is a prioritized, tappable action list; "nothing to do"
state is explicit.

### QW7 — Per-load P&L / margin  ·  [BOT-ASSIST] · S
**What:** `/margin <loadRef>` or "what did load 4412 make" → revenue − driver
pay − net, from `Financials` (already integer cents, already computed by
`settle()`). Future: subtract fuel/tolls once expense capture exists (deferred).
**Build:**
- `reports.ts :: loadMargin(ref)` — resolve load by id/loadNumber (reuse the
  ambiguity-refusing resolver from `intents.ts :: updateStatus`), format
  gross/driverPay/netProfit + margin %.
- `bot.command("margin", …)` + `LOOKUP_LOAD`-style intent.
**Schema:** none. **Intent:** fold into QW4's `LOOKUP_LOAD`.
**Done when:** `/margin <ref>` returns the load's money breakdown; ambiguous ref
refuses (never guesses).

### QW6 — Invoice generation from a delivered load  ·  [BOT-ASSIST] · M (keystone)
**What:** the functional keystone — today we track `Financials` but never
produce an invoice, so AR ages against nothing. On a load going Delivered (or
`/invoice <ref>`), generate a numbered invoice, set
`invoiceStatus='Invoiced'`, `invoiceNumber`, `dueDate` (from `paymentTerms`),
and produce a sendable artifact (PDF or formatted message + the R2-stored backup).
**Build:**
- `src/lib/invoice.ts :: createInvoice(loadId)` — allocate `invoiceNumber`
  (sequential; store a counter in `AppConfig` key `invoice_seq`, or
  `INV-<yyyymm>-<n>`), compute `dueDate = deliveryDate + termsDays(paymentTerms)`,
  set the `Financials` fields in one transaction.
- Artifact: start with a clean formatted Telegram message + (optional) a PDF via
  a lightweight renderer; attach the R2 `sourceDocumentKey` backup link.
- Hook into `updateStatus` (when newStatus='Delivered', offer/auto-create the
  invoice) and a `/invoice <ref>` command.
- This makes QW1's "unbilled" precise: `invoiceStatus` is now actually driven.
**Schema:** none required (fields exist). Optional later: an `Invoice` table if
multi-VIN partial invoicing is needed (deferred — see roadmap).
**Done when:** delivering a load yields a numbered invoice with a due date and a
sendable artifact; it then shows as billed (drops out of `/unbilled`).

---

## Cross-cutting plumbing to do NOW (cheap, unblocks deferred work)

### Driver-assignment plumbing (NOT the dashboard)  ·  S
`Load.driverId` + the `driver` relation exist but are never set, so
per-driver reports return 0 (known Tier-1 debt). Add a minimal
**assign step** — `/assign <loadRef> <driver>` or an inline picker — that sets
`driverId`. Do the *plumbing* now; skip the *leaderboard/scorecard* (deferred —
at 5–10 trucks the owner knows every driver personally). This also fixes the
per-driver-report=0 bug and unblocks every deferred per-driver feature.

---

## DEFER until scaling (≈50 trucks) — real, but premature at 5–10

The owner's head still holds this state at 5–10 trucks, so software ROI is near
zero until headcount/volume grows. Build the data-capture plumbing where cheap
(so history accrues), defer the analysis surfaces.

| Deferred feature | Why it waits | Pre-req to capture now? |
|---|---|---|
| **Driver leaderboard / scorecard / per-driver deep-dive** | Knows all ~6 drivers personally | Do `driverId` plumbing now; skip dashboards |
| **Capacity / utilization / pipeline board** | Eyeballs the fleet in his head | — |
| **Lane / broker / truck profitability rollups** | Needs volume to be meaningful | accrues once invoicing (QW6) runs |
| **Broker credit / days-to-pay scoring** | No payment-history corpus yet | `paidDate` capture (QW3) builds it |
| **Multi-user role-scoping (owner vs dispatcher views)** | He IS both roles | allowlist already keyed on TG id |
| **Detention timers / ETA-to-broker / scheduled check-ins** | Coordinate by phone at this size | — |
| **Compliance/expiry reminders (insurance/IFTA/CDL)** | Few assets, tracked by memory | low-cost to add when asked |
| **VIN decode (vPIC), VIN↔order reconciliation** | Nice-to-have, not cash-flow | VIN already captured |

### Next MAJOR milestone (after the cash-flow wins) — eBOL / inspection / POD
**eBOL + dual-end photo inspection + POD capture** is the car-haul table-stakes
incumbents (Super Dispatch, Central Dispatch, Ship.Cars) have and we have zero.
It is the single biggest differentiator AND a real feature arc (guided per-angle
photo flow, pickup-vs-delivery damage linking, claim-packet assembly), so it is
**not a quick win** — schedule it as the next major milestone once QW1–QW7 ship.
Reuses the existing photo-intake + R2 pipeline.

## APP-ONLY / never-bot (Tier-3 SELLABLE — integrations)
Factoring submission, QuickBooks invoice/payment sync, fuel-card / IFTA import,
load-board booking (Central/Super/Ship.Cars), multi-car rig slot planning,
route/trip sequencing. Don't touch until multi-tenant or the owner asks.

---

## One-line cut
**Now (5–10 trucks):** turn captured data into cash-flow alerts + invoicing
(QW1–QW7) + driver-assignment plumbing. **Defer (scaling to 50):** anything that
ranks or plans across many drivers/trucks/loads. **Next major:** eBOL/POD.
