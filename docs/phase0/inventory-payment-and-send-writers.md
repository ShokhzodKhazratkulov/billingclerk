# Phase 0 — Inventory: every payment writer, every external-send path

**Plan reference:** `docs/NEEDS_ATTENTION_AGENT_IMPLEMENTATION_PLAN.md` §15 Phase 0
("inventory every payment writer... and every external-send path") and §8.1 (the
concurrency-safe contract `markPaidTx` and every racing writer must share before Phase 4).

**Status: READ-ONLY.** No file under `src/`, `prisma/`, `scripts/`, `e2e/`, or `apps/` was
created, edited, or deleted. No git command was run. Production was never contacted (`.env`
is read-denied to this agent). Two experiments ran against the **local throwaway** database
(`postgresql://usaidkhujaev@localhost:5433/na_clean`, full migration history, Postgres 16) to
independently corroborate a sibling report's live reproduction; the test rows were
`orgracetest1` / `loadracetest1` / `finracetest1` and are still present on that disposable DB.

**Relationship to two sibling Phase-0 reports.** While building this census, two other
in-flight Phase-0 reports were found already on disk, each doing a live-reproduced deep dive
on one red-team risk:

- `docs/phase0/risk-1-markpaid-concurrency.md` — `markPaidTx`'s read-then-blind-update race,
  reproduced twice on the local DB (the loss, and the two fixes that already exist elsewhere
  in this repo). Its caller-by-caller table (§1.4) is the same set of writers this report
  independently arrived at; the two are cross-checked against each other below.
- `docs/phase0/risk-2-resend-outcome-ambiguity.md` — the AR dunning email's ambiguity
  collapse, including a live probe proving `reconcileSendingActions` writes `"sent"` with
  `outboundFetchCalls: 0`.

This report does not re-derive either finding in full; it **cites** them for depth and adds
what they do not cover: the complete money-writer census (including the writers that are
*not* racy and the ones outside `markPaidTx` entirely), the complete external-send census
(including the three send paths that already implement the contract the plan wants), and the
explicit headcount the plan's Phase 0 gate asks for.

---

## Part A — Every writer of `Financials` paid state

"Paid state" = `invoiceStatus`, `paidAmountCents`, `paidDate`, `paymentReference` on the
`Financials` table (`prisma/schema.prisma:1071-1131`; no `version`/optimistic-lock column
exists on the row — confirmed by reading the model, there is nothing but the four
value columns and the QBO bookkeeping columns).

### A.1 Census

| # | Writer | Entry point | Money write site | Lock? | CAS in the `WHERE`? | Branches on affected-row-count? | Money via `money.ts`? |
|---|---|---|---|---|---|---|---|
| 1 | `markPaidTx` (shared helper) | `src/lib/mobile/finance-mutations.ts:163` (native app) | `src/lib/financials/mark-paid.ts:118` (read) → `:171` (write) | **No** (helper itself takes none) | **No** — `WHERE (id, orgId)` only | **No** — `updateMany`'s `count` is never bound (`:171`) | No — trusts caller's already-cents `amountCents`; validates integer/non-negative only (`:109-114`) |
| 1′ | `markPaidTx` (same helper, second caller) | `src/lib/recon-agent/decide.ts:228` (recon-agent approve) | same as above | **No** — no `FOR UPDATE`/advisory lock anywhere in `src/lib/recon-agent/` (grep-confirmed, zero hits) | same **No** | same **No** | evidence's `amountCents` is already integer cents from extraction; no `money.ts` call here either |
| 1″ | `markPaidTx` (same helper, one-off) | `scripts/audit/book-confirmed-payments.mts:527` | same as above | **No** | same **No** | same **No** | n/a |
| 2 | Web PUT `/api/loads` (does **not** call `markPaidTx` — separate inline logic) | `src/app/api/loads/route.ts:26` (`PUT`) | nested `financials.upsert` inside `tx.load.update` at `:463-498`, values built at `:302-338` | **Yes** — `lockOrderThenLoadTx` (`route.ts:73`) → `SELECT ... FOR UPDATE` on `Order` then `Load` (`src/lib/p6/load-update-guard.ts:11-22`), **then re-reads** `currentLoad` (`route.ts:74-82`) before deciding `becomingPaid`/`wasPaid` | Lock substitutes for CAS (correct: lock-then-reread) | N/A (lock, not CAS) | **Yes** — `toCents(financials!.paidAmountCents)` (`route.ts:328`, `:331`), imported from `@/lib/money` (`route.ts:5`) |
| 3 | Telegram bot `paid:` callback (does **not** call `markPaidTx`) | `src/lib/telegram/bot.ts:275` | `tx.financials.updateMany` at `:302-312` | No lock | **Yes** — `invoiceStatus: { not: "Paid" }` (`:304`) | **Yes** — `res.count === 0` branches to "already paid" vs "not found" (`:313-320`) | No conversion needed — writes the already-cents `grossRate` column verbatim (`:310`) as the assumed-full-payment default |
| 4 | QBO `syncPaymentsFromQbo` (cron, does **not** call `markPaidTx`) | `src/lib/qbo/invoice-sync.ts:428-523`, invoked from `src/app/api/cron/sync-qbo/route.ts:156` (daily `0 6 * * *`, `vercel.json:11-13`) | `tx.financials.update({ where: { id: fin.id } })` at `:468-482` | **No** | **No** — `id` only, no `orgId`, no status predicate | **No** — plain `update`, not `updateMany`; no count to check | **N/A by design** — `paidAmountCents` deliberately left untouched (comment `:473-480`, "never a measured amount") |
| 5 | Invoice void `/api/invoices/void` (reverses paid/billed state) | `src/app/api/invoices/void/route.ts:12` | `tx.financials.updateMany` at `:36-45` | No lock | **Yes — exact prior-value CAS**: `invoiceStatus: priorStatus` (`:40`), the value read one statement earlier | **Yes** — `updated.count !== 1` → typed `"conflict"` → HTTP 409 (`:46`, `:81-85`) | N/A (status-only reversal, no amount write) |
| 6 | Load creation with an initial Paid state | `src/lib/loads/create.ts:225-248` | `tx.load.create` nested `financials.create` | N/A — `INSERT`, no existing row to race against | N/A | N/A | client-supplied `createPaidAmountCents`, upstream of this file |
| — | Five historical one-off data-repair scripts (`apply-billing-unpaid.mjs:90`, `backfill-due-dates.mjs:68`, `fix-unpaid-invoice-status.mjs:89`, `fix-week-amount-discrepancies.mjs:143`, `backfill-seaford-350.mjs:96`) | manual `node`/`tsx` invocation only | direct `tx.financials.update`/`updateMany`/`create` | varies, none audited here | varies | varies | n/a | **Not wired to any cron or route** — `grep -rln` for each script's basename against `src/` and `vercel.json` returns zero hits. They are operator-run tools, not concurrent production traffic, but nothing prevents an operator from running one while the app is live. |

Every writer above (rows 1–5) uses the same fail-open audit call, `logAction`
(`src/lib/audit.ts:121`, documented "never throws — on failure it captures to Sentry and
returns", `:111`, `:142`). **No throwing `critical-audit.ts` exists in this tree** —
`find src -iname "critical-audit*"` returns nothing; `docs/NEEDS_ATTENTION_AGENT_IMPLEMENTATION_PLAN.md`
§18 line 1526 is the only hit for the name anywhere in the repo, listing it as planned. The
plan's §9 "high-impact paths require fail-closed critical audit inside the transaction" is
therefore not met by *any* current money writer, not a subset — this confirms red-team risk 3
("the general audit writer is fail-open even on current money/outbound call paths") by the
file's absence, not by inference. A third sibling Phase-0 report,
`docs/phase0/risk-3-audit-fail-open.md`, went deeper than this document needed to and found
the mechanism is sharper than the red-team phrasing: because `logAction` runs the audit
`INSERT` **inside the caller's own transaction** (`audit.ts:124`, required `tx` param) and the
`catch` only swallows the *JavaScript* exception, an audit-write failure that poisons the
underlying Postgres transaction (not every failure does) can abort the whole transaction —
money write included — while every layer above still returns success. Defer to that report for
the money/outbound-specific sizing (40 call sites, 6 vs. 32 split by failure mode); this
document's own finding is the narrower one — every Part A writer shares the same non-throwing
call, so none of them meets §9's fail-closed bar today.

### A.2 The architecture in one sentence: two lock cliques, and two writers in neither

Rows 2 (web PUT) and the mobile caller of row 1 (`finance-mutations.ts:129-133`) both take
`SELECT ... FOR UPDATE` on the **`Load`** row before touching `Financials` — they mutually
exclude each other on the same load. Row 1′ (recon-agent) and row 4 (QBO sync) take **no lock
of any kind**, on `Load` or `Financials`. A Postgres row lock only blocks another statement
that tries to lock the *same row*; locking `Load` does nothing to a writer that goes straight
at `Financials`, which is exactly what `markPaidTx` and `syncPaymentsFromQbo` do. So:

- mobile ⟷ web PUT: **serialize correctly** (same lock, same row).
- recon-agent ⟷ web PUT, recon-agent ⟷ mobile, recon-agent ⟷ QBO, web PUT ⟷ QBO, mobile ⟷
  QBO: **nothing serializes them.** Whichever of the two blind writers (`markPaidTx`'s
  `updateMany` at `mark-paid.ts:171`, or QBO's `update` at `invoice-sync.ts:468`) commits last
  wins outright — the loser's write silently vanishes, with `count: 1` returned to *both*
  sides, because neither `WHERE` clause encodes anything about the row's current state.

Telegram's `paid:` handler is the one writer outside the lock clique that still protects
itself, via the `invoiceStatus: { not: "Paid" }` CAS — but only against a row that is already
`Paid`; it does nothing for two writers racing to be the *first* to reach `Paid` with
different amounts.

**Live corroboration (this session, local `na_clean`, independent of the sibling report's own
run).** Two `psql` sessions replayed the exact statement shapes of `mark-paid.ts:118` and
`:171` — a plain `SELECT`, a 2-second gap standing in for the live-re-derive +
`flipGuarded` round trip that separates them inside `decide.ts` (`:174-228`), then the
identical blind `UPDATE ... WHERE id = $1 AND "orgId" = $2`. Session B (mimicking a real,
concurrent web payment) committed *first*, in the 2-second gap, with `paidAmountCents=50000`
and `paymentReference='REAL-PAYMENT-B'`. Session A (mimicking the recon-agent booking) then
woke and ran its write unconditionally:

```
=== Writer A ===
BEGIN
      id      | invoiceStatus | paidAmountCents
--------------+---------------+-----------------
 finracetest1 | Sent          |
UPDATE 1
COMMIT
=== Writer B (committed first, mid-A's-gap) ===
BEGIN
UPDATE 1
COMMIT
=== Final row ===
      id      | invoiceStatus | paidAmountCents | paymentReference
--------------+---------------+-----------------+------------------
 finracetest1 | Paid          |           42000 | EVIDENCE-REF-A
```

Both writers reported `UPDATE 1` — no error, no serialization failure, no conflict signal —
and the row now holds A's stale amount, silently discarding B's already-committed real
payment. This matches the sibling risk-1 report's own reproduction (same mechanism, same
`UPDATE 1`/`UPDATE 1` result, opposite label assignment) run independently in this session;
see that report §2 for the deeper version with `moneyEditChanges`/audit-row consequences and
the two contrasting fixes (Telegram's CAS, mobile/web's lock) proven to close it.

### A.3 Answer to the plan's Phase-0 question: how many distinct money writers, and one contract or several?

**At least five distinct, independently-implemented writer code paths touch `Financials`
paid state in live production traffic** (mobile+recon-agent share one implementation —
`markPaidTx` — but that implementation itself has two independent callers reaching it through
different transactions and different preceding checks, which is what matters for a race):

1. `markPaidTx` via the native mobile app,
2. `markPaidTx` via the reconciliation agent's human-approve,
3. the web `PUT /api/loads` mark-Paid,
4. the Telegram bot's `paid:` callback,
5. the daily QBO payment sync,

plus a sixth at load-creation time (no race exposure) and an unbounded number of one-off
manual scripts (also using `markPaidTx`, not concurrently running under normal operation).

**They share zero contracts today.** Three different concurrency strategies are in use, and
none of the five implements the full §8.1 requirement (lock-or-CAS **and** revalidate status/
COD/amount/date/reference **and** branch on affected-row-count-exactly-one **and** commit
evidence-consumption plus a fail-closed audit in the same transaction):

- **Row-lock strategy** (web PUT, and mobile's caller of `markPaidTx`) — correct against each
  other, blind against the other three.
- **Narrow CAS strategy** (Telegram bot: `invoiceStatus <> 'Paid'`) — correct only against
  "was already Paid"; no protection for two simultaneous first-time bookings with different
  amounts.
- **No protection at all** (`markPaidTx`'s own write, reached by both mobile *after* its lock
  and recon-agent with no lock at all; QBO sync) — this is the writer that actually loses
  money in the reproduction above, and it is reached by **two** of the five call sites, not
  one, which is why this is a systemic contract gap rather than a single bug in one caller.

The one existing writer that *does* implement the plan's full target shape is **not** a
`Financials`-paid writer at all — it is the invoice-void reversal (`invoices/void/route.ts:36-46`):
exact prior-value CAS in the `WHERE`, `count !== 1` branching to a typed 409. That pattern,
not `markPaidTx`'s, is the one Phase 4 should generalize; the sibling risk-1 report reaches
the identical recommendation independently (§6, item 1) by proving the CAS predicate — not
the lock, and not the count check alone — is what actually stops the loss.

**Reproduced, not assumed: red-team risk 1 is CONFIRMED** (§A.2 above; sibling risk-1 report
§2 for the fuller version). **Red-team risk 3 is CONFIRMED** by the absence of
`critical-audit.ts` (§A.1 above). Risks 4 (recon prompt injection) and 5 (AR autonomy config
per org) are outside this document's Part A/B scope; risk 4's hardening claims live at
`src/lib/recon-agent/llm-adjudicate.ts:24-31` and were read but not adversarially tested here
— that needs its own pass. Risk 5 needs a live query against `OrgConfig`/AR-agent settings,
listed in the gaps section below.

---

## Part B — Every path that sends email or a message

### B.1 Census

| # | Path | Entry point | Durable attempt row **before** dispatch? | Provider idempotency key? | What survives a mid-dispatch crash? |
|---|---|---|---|---|---|
| 1 | Raw Resend transport (shared by everything below) | `src/lib/email.ts:59-120` | N/A — this is the transport, not a caller | **No.** `grep -rn "Idempotency-Key" src/` on the Resend path: zero hits. Only `Authorization`/`Content-Type` headers are sent (`:87-90`). Resend supports the header (per sibling risk-2 report §1.1, fetched from Resend's docs 2026-08-04); nothing in this codebase sends it. | Returns `{ok, messageId, attempted}` — `attempted:false` only when `RESEND_API_KEY` is unset (`:68`, no bytes left the process); every other failure path, including a thrown timeout, returns `attempted:true` (ambiguous) (`:113`, `:118`). This signal exists and is correct; whether a *caller* uses it varies enormously — see rows 2–5. |
| 2 | AR dunning email (`recon-collections` — the plan's `send-dunning-email` action) | `src/lib/ar-agent/execute.ts:379-582` | **Partial.** The claim tx flips `AgentAction.status → "Sending"` *before* `sendEmail` is called (`:397-471`, commit before `:544`) — a durable marker that *something* is in flight, but not a per-provider attempt ledger (no payload hash, no reservation of a Resend idempotency key, no `Processing`/`Sent`/`Unknown` state machine). | **No** — `sent.attempted` is read from `sendEmail`'s result and then **discarded**; `outcome = sent.ok ? "sent" : "bounced"` (`:548`) collapses three materially different situations (`ok:false,attempted:false` / `ok:false,attempted:true` / thrown-timeout) into one value that the schema documents as "a hard bounce came back" (`prisma/schema.prisma:1970-1973`) and that no bounce webhook ever produces. | If the finalize tx (`:557-580`) fails, the row stays `"Sending"` and the known in-memory `outcome` (possibly a **definitive** `"bounced"` from an unset API key) is discarded to Sentry only. **The recovery path, `reconcileSendingActions` (`:720-803`), unconditionally re-derives `outcome = "sent"` for any `Sending` row with a trusted recipient (`:773-780`) — with zero provider contact.** This is exactly red-team risk 2; see `docs/phase0/risk-2-resend-outcome-ambiguity.md` for the live probe (`outboundFetchCalls: 0`, `RESEND_API_KEY` unset, ledger still asserts `"sent"`) and the full blast-radius analysis (suppressed real chasing, unbounded duplicate chasing, caps that only count `"sent"`). |
| 2′ | AR Level-4 "flag for call" (**not covered by the sibling risk-2 report** — found independently in this pass) | `src/lib/ar-agent/execute.ts:508-515` | N/A | N/A | **There is no dispatch machinery at all for this channel.** `channel = "telegram-digest"` and `outcome = "sent"` are written (`:512-514`) with **zero** external call anywhere in the function — no email, no Telegram API call, nothing. `grep -rln "telegram-digest" src` returns exactly one file: `execute.ts` itself. Nothing reads that channel value to actually push a Telegram message. So a Level-4 dunning action is recorded as `"sent"` for a "send" that has no implementation anywhere — worse than ambiguous, because there was never a provider call to be ambiguous *about*. This matches the plan's own target for `flag-for-call` ("internal-only; no external message" — §8.1 table), so the *intent* is right, but the **outcome value `"sent"` is the wrong word for it** and is indistinguishable, in every field any consumer reads (per the sibling risk-2 report §4's column-by-column table), from a real email. |
| 3 | Invoice manual resend | `src/lib/invoice-resend.ts` + `src/app/api/invoices/resend/route.ts` | **Yes.** `claimInvoiceResend` creates a `NotificationLog` row *before* `sendEmail` is called, keyed `(orgId, kind="invoice-manual-resend", dedupeKey)`, backed by the DB-level `@@unique([orgId, kind, dedupeKey])` (`prisma/schema.prisma:105`) — a true CAS via unique-constraint violation, not a predicate. | No (same underlying `sendEmail`), but the **claim** substitutes a local idempotency key for the provider one. | **Correctly attempted-aware.** `releaseInvoiceResendClaim` is documented "NEVER called for an ambiguous transport failure" (`:53-60`) and the caller only invokes it when `sendEmail` returned `attempted:false` (per sibling risk-2 report §1.2, confirmed independently by reading `invoice-resend.ts:61-74`'s own docstring). An ambiguous failure keeps the claim, so a retry of the same `requestId` cannot double-send. |
| 4 | Report email | `src/lib/report-email.ts:41-95` | **Yes** — same `NotificationLog` claim-first pattern (`:55-62`), explicitly documented as reusing the invoice-resend spine (`:3-16`). | No (same transport) | **Yes, attempted-aware** — `result.attempted` is read directly (`:70`) and gates the release (`:69-86`); this is the one caller of `sendEmail` in the whole repo that does what execute.ts should. |
| 5 | Settlement statement resend | `src/lib/statement-resend.ts` + `src/app/api/settlements/statement/route.ts:116-133` | **Yes** — same `NotificationLog` claim pattern (`statement-resend.ts:8-26`). | No | **Fail-closed, not attempted-aware.** The route never releases the claim on any failure (`route.ts:124-131`) — a definitive non-send and an ambiguous one are both left claimed, forcing a new `requestId` for any retry. Safer than row 2 (never risks a double-send) but stricter than rows 3–4 (a legitimately-fixable failure, e.g. a bad email on file, still burns the `requestId`). |
| 6 | Gmail send (compose/reply, used for AR reply threads and general mailbox use — **not** the dunning path) | `src/lib/gmail/send-attempt.ts` + `src/app/api/gmail/send/route.ts` | **Yes — the strongest pattern in the repo.** `claimGmailSend` (`:67-155`) creates a `GmailSendAttempt` row keyed `(gmailConnectionId, userId, requestId)` (DB-unique, `prisma/schema.prisma:2554`) *before* touching Gmail, with a full `Processing \| Sent \| Unknown \| Failed` state machine (`schema.prisma:2542`). | **Yes, in spirit** — the local `requestId` plus a SHA-256 `payloadHash` of the exact message (`hashGmailSendPayload`, `:36-65`) is Gmail's own dedupe substrate; a same-`requestId`-different-payload replay is refused as `"conflict"` (`:115-117`), never silently resent. | **Exactly right.** Only a definite `"Failed"` attempt may be reclaimed, via a CAS `updateMany` on `status: "Failed"` (`:134-146`); a `"Processing"`/`"Unknown"` row is left alone and surfaces to the caller as `"unknown"` rather than being blindly retried. `finishGmailSendAttempt` (`:157-181`) CASes on `status: "Processing"` so a stray late finish can't clobber a result someone already reconciled. This is the shape `OutboundSendAttempt` (plan §6.4) already exists once in this codebase — the plan's own text notes the schema field for it is deferred to the same migration that will generalize this exact table (`prisma/schema.prisma:2827-2830`). |
| 7 | Telegram bot interactive replies (`ctx.reply`, `ctx.editMessageText`, `ctx.answerCallbackQuery`) | `src/lib/telegram/bot.ts` throughout | No durable ledger | N/A (synchronous request/response within one webhook invocation) | Lower risk by construction — these are direct replies inside a single Telegram webhook call, not background fire-and-forget; a failure surfaces to the same user in the same interaction rather than being silently lost. Still: nothing durable proves any given reply was delivered. |
| 8 | Telegram morning digest push (up to ~11 messages/org/day: summary + per-overdue-invoice cards) | `src/app/api/cron/billing/route.ts:146-437`, cron `0 8 * * *` | **Day-grain only, not per-message.** `runOrgBilling` claims `NotificationLog(kind="billing-cron", dedupeKey=UTC day)` **before any send** (`:150-174`), explicitly documented: *"Tradeoff: a crash after claim but before send loses that day's digest (next day self-heals)"* (`:155-156`). This is an honest, self-aware, self-healing design — but it is a claim on the **run**, not on any individual one of the up to 11 messages inside it. | No | If the process dies after message 3 of 11, there is **no record of which messages went out**; the per-message `deliveryAttempted`/`deliveryFailed` counters (`:391`, `:413`) are in-memory only, reported in the function's own summary object and never persisted. The day's claim is already consumed, so nothing retries the remaining 8 messages until tomorrow's run (which sends a *fresh* digest, not the missed one). This is a deliberate, documented trade-off for a low-stakes internal notification, not a defect on the order of row 2 — flagged here for completeness of the Part B inventory, not as a new confirmed risk. |

### B.2 Answer to Part B's implicit question: is there one contract for external sends?

**No — three, and the highest-stakes one (money-adjacent AR dunning) uses the weakest.**
Three genuinely different patterns coexist for the *same* transport (`sendEmail`/Resend):

- **No ledger, ambiguity discarded** — AR dunning (row 2). This is the plan's target for
  `OutboundSendAttempt` (§6.4, §9.1) precisely because it is missing here.
- **Claim-then-release-if-provably-safe** — invoice resend and report email (rows 3–4).
  Correct and already attempted-aware.
- **Claim-then-never-release** — statement resend (row 5). Safe but not attempted-aware.

And a **fourth**, structurally superior pattern already exists for a different provider
(Gmail, row 6) — `Processing → Sent | Unknown | Failed` with a reclaim CAS — which is the
shape the plan wants generalized. **Phase 4 does not need to invent this design; it needs to
port row 6's shape onto row 2's call site**, which is exactly the sibling risk-2 report's
recommendation (§7).

---

## Gaps — what needs production, stated as exact queries

1. **Has the Part A race already cost money?** (Same query the sibling risk-1 report already
   supplies, §5 item 1 — not repeated here to avoid drift between the two documents; run that
   one.)
2. **Has the Part B fabrication already fired, and how often?** Sibling risk-2 report §6 items
   1–3 give the exact SQL (`DunningEvent.agentReasoning LIKE '%[reconciled]%'`, stuck-`Sending`
   age, and the `outcome` distribution). Not repeated here.
3. **Is `RESEND_API_KEY` / `RESEND_FROM` actually set in production?** If unset, every current
   AR send is a definitive `attempted:false` non-send that the code nonetheless writes as
   `"bounced"` (row 2), and every stuck `"Sending"` row from that period would already be
   `reconcileSendingActions`-inferred to `"sent"`. This single fact changes the finding from
   "an ambiguity risk under load" to "the default behavior of every AR send today." Read the
   Vercel dashboard directly (the CLI `vercel env pull` is known-unreliable on this project
   per prior-session memory) — do not infer from code alone.
4. **Is QuickBooks actually connected for the production org?** `isQboConfigured()`
   (`src/lib/qbo/client.ts`, gated at `cron/sync-qbo/route.ts:55-63`) and a live
   `OrgConfig` row for `qbo_realm_id` determine whether writer #4 in Part A is dormant or
   live. If dormant, its race exposure is theoretical until the org connects; if live, it is
   the widest-window writer in the census (one QBO HTTP round-trip per candidate row, across
   two separate transactions — `invoice-sync.ts:432` vs `:467`) and should be the first one
   fixed. Query: `SELECT "orgId" FROM "OrgConfig" WHERE key = 'qbo_realm_id';` under
   `rls_app`/service role, or check the Vercel env for the QBO OAuth app credentials.
5. **Risk 4 (recon prompt injection) and risk 5 (AR autonomy per org)** were not exhaustively
   tested in this pass — out of Part A/B's assigned scope. Risk 4's claimed hardening is at
   `src/lib/recon-agent/llm-adjudicate.ts:24-31`; risk 5 needs
   `SELECT "orgId", value FROM "OrgConfig" WHERE key LIKE 'ar_agent%'` (or the equivalent
   config table) against production to see which organizations, if any, currently carry
   `auto-level-1`/`full-auto` rather than `draft-only`. Both should get their own Phase-0
   pass if one has not already landed alongside these two sibling reports.
6. **Migration-ancestry anomaly, noted but out of this document's scope:** `prisma/schema.prisma`
   already contains the `NeedsAttentionItem`/`AttentionCommand`/`AgentRun` models
   (`:2791-2837` and preceding), and `prisma/migrations/20260804120000_needs_attention_phase1/`
   exists on this branch. Phase 0 is read-only and did not create these — they predate this
   task's dispatch. Whether this migration is actually applied to production, and how it
   reconciles with the plan §6.5 statement that the MCP dedupe migration is "currently
   unmerged," is squarely a Phase-0 migration-ancestry question this document did not chase;
   flagging it so the coordinator's ancestry pass (if a separate one is running) picks it up.
