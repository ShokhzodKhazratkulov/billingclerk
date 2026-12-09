# Phase 0 — Risk 3: "the general audit writer is fail-open even on current money/outbound call paths"

**Verdict: CONFIRMED — and the mechanism is materially different from, and worse than, the red team's description.**

The red team's phrasing implies the failure is *a money mutation commits while its audit row does not exist*.
That is true for only **6 of the 40** money/outbound audit sites. For the other **32**, the measured behaviour
is the inverse and considerably more dangerous: **the audit failure silently discards the entire transaction —
the money write, the ledger row, the status flip — while every layer above it returns success.**

- `src/lib/critical-audit.ts` **does not exist**. `grep -rn "critical-audit\|criticalAudit"` over the repo
  (excluding `node_modules`/`.next`) returns hits **only inside
  `docs/NEEDS_ATTENTION_AGENT_IMPLEMENTATION_PLAN.md`** — §18 line 1526 lists it as a *planned* file
  (`critical-audit.ts  # fail-closed high-impact audit`). So the split the task asked about does not exist yet:
  **100% of the 116 audit call sites in this repository use the fail-open logger.** That split is the Phase 4
  work item, and this document sizes it.

Everything below was reached by opening the file or running the command shown. Nothing is inferred.

---

## 1. The writer

`src/lib/audit.ts` is 146 lines. The contract is stated at the top and implemented at the bottom.

`src/lib/audit.ts:6-8`:

```
 * Two hard rules:
 *  - FAIL-OPEN: a logging failure must NEVER break the mutation it records.
 *    Everything here is wrapped so a DB hiccup on the audit write is swallowed.
```

`src/lib/audit.ts:121-146` — the whole writer:

```ts
export async function logAction(
  actor: OrgSession,
  input: AuditInput,
  tx: Prisma.TransactionClient
): Promise<void> {
  try {
    await tx.auditLog.create({ data: { ... } });
  } catch (e) {
    // Fail-open: never break the caller's mutation because audit logging failed.
    captureError(e, { scope: "audit.logAction", extra: { action: input.action } });
  }
}
```

Two properties matter and both are load-bearing:

1. `tx` is a **required** parameter (`src/lib/audit.ts:124`). The docstring at `src/lib/audit.ts:114-119`
   explains why: `AuditLog` is RLS-governed, so the insert needs the caller's `app.current_org` GUC.
   The consequence nobody wrote down is that the audit insert therefore runs **inside the caller's
   transaction**, not beside it.
2. The `catch` swallows and returns normally. `captureError` (`src/lib/observe.ts:17-40`) writes one
   `console.error` JSON line and forwards to Sentry (`Sentry` is a **no-op without a DSN** — the file
   says so at `src/lib/observe.ts:5-6`).

`src/lib/audit.test.ts` has **zero tests for `logAction`**. `grep -n "describe\|it("` shows only
`describe("moneyEditChanges")` and `describe("maskSecrets ...")`. The failure path this document is about
is not covered by any test in the repository.

---

## 2. The mechanism, proven

### 2.1 Every audited mutation runs in a Postgres interactive transaction

`src/lib/with-org.ts:50-56`:

```ts
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return fn(tx);
    },
```

### 2.2 Postgres silently converts `COMMIT` on an aborted transaction into `ROLLBACK`

Run against the local throwaway DB (`postgresql://usaidkhujaev@localhost:5433/na_clean`):

```
BEGIN;
CREATE TEMP TABLE p0_effect(v int);
INSERT INTO p0_effect VALUES (1);
INSERT INTO "AuditLog" (id,"orgId",action) VALUES ('p0x','org_does_not_exist','x');
COMMIT;
```

Real output:

```
BEGIN
CREATE TABLE
INSERT 0 1
ERROR:  insert or update on table "AuditLog" violates foreign key constraint "AuditLog_orgId_fkey"
DETAIL:  Key (orgId)=(org_does_not_exist) is not present in table "Organization".
ROLLBACK
```

`COMMIT` returned the command tag **`ROLLBACK`** and raised **no error**. That is the whole defect in one line:
a swallowed statement error inside a transaction is not "the audit row is missing", it is
"the transaction is already dead and the commit is a no-op that reports nothing".

### 2.3 End-to-end through the real Prisma + `withOrg` + `logAction` stack

Script: `/private/tmp/claude-501/-Users-usaidkhujaev-BillingClerk/27a8e09f-b0fe-4dc3-b997-4863041cfa10/scratchpad/risk3-repro.mjs`
(byte-for-byte copies of `withOrg`'s `$transaction` shape and `logAction`'s try/catch, real `@prisma/client` 7.8.0
+ `PrismaPg` adapter, real `Organization`/`Load`/`Financials` rows, local DB only).

Real output:

```
===== A. CONTROL — audit succeeds (orgId valid) =====
   logAction returned: audit-written
   withOrg tx: RESOLVED (no error thrown to caller)
   after : { invoiceStatus: 'Paid', paidAmountCents: 100000, paymentReference: 'ACH-PHASE0-RISK3' } audits: 1
   >>> MONEY COMMITTED? YES (Paid booked)

===== B. INJECTED FAILURE — audit insert fails, logAction swallows =====
   [logAction] SWALLOWED: P2003 | Foreign key constraint violated on the constraint: `AuditLog_orgId_fkey`
   logAction returned: audit-swallowed
   withOrg tx: RESOLVED (no error thrown to caller)
   after : { invoiceStatus: 'Sent', paidAmountCents: null, paymentReference: null } audits: 0
   >>> MONEY COMMITTED? NO (still Sent — silently rolled back)
```

**`prisma.$transaction` RESOLVED with the callback's success value while nothing committed.** The caller
cannot tell scenario A from scenario B by any return value, exception, or affected-row count.

### 2.4 The same result under the production failure mode named in `audit.ts`'s own docstring

`audit.ts:114-119` says the realistic failure is the RLS insert policy rejecting the audit row under the
prod `rls_app` (NOBYPASSRLS) role. Reproduced on the `rls_probe` NOBYPASSRLS role. The policy is real:

```
 polname          | polcmd |                   using                                    |                  withcheck
 tenant_isolation | *      | ("orgId" = current_setting('app.current_org'::text, true)) | ("orgId" = current_setting('app.current_org'::text, true))
 relrowsecurity | relforcerowsecurity
 t              | t
```

Injection — a `logAction` whose `actor.orgId` differs from the `withOrg` GUC (RLS `WITH CHECK` denial),
run as `rls_probe`:

```
BEGIN
 set_config = orgp0r2
UPDATE 1                                   <-- the money write
ERROR:  new row violates row-level security policy for table "AuditLog"
ROLLBACK                                   <-- the COMMIT
--- post-state as owner:
 Overdue       |                           <-- invoiceStatus, paidAmountCents: unchanged/NULL
```

The money `UPDATE` reported `UPDATE 1` and then evaporated. In the application this path is invisible:
`logAction` swallows the `ERROR`, `withOrg` resolves, the route returns 200.

### 2.5 The three behavioural classes

Second script (`.../scratchpad/risk3-repro2.mjs`), real output:

```
===== C. audit fails MID-transaction, more work follows =====
   [logAction] SWALLOWED: P2003 | Foreign key constraint violated ...
   withOrg tx: REJECTED -> current transaction is aborted, commands ignored until end of transaction block
   after: { invoiceStatus: 'Sent', paidAmountCents: null } audits: 0

===== D. logAction NOT awaited (floating promise) =====
   [logAction] SWALLOWED: P2028 | Transaction already closed: A query cannot be executed on a committed transaction.
   withOrg tx: RESOLVED (no error to caller)
   after: { invoiceStatus: 'Paid', paidAmountCents: 100000 } audits: 0
```

So the position of `logAction` inside the transaction decides the failure mode:

| Class | Shape | Measured behaviour on an audit-write failure |
|---|---|---|
| **A** | audit is the **last** statement in the effect's own tx | **Effect silently discarded. Success fabricated.** No exception anywhere. |
| **B** | audit is **followed** by more `tx.*` work | Next statement raises `current transaction is aborted` → tx rejects → route 500s. Loud, effect correctly rolled back. |
| **C** | audit alone in its **own** `withOrg` tx, after a non-transactional effect | True classic fail-open: effect stands, audit row missing. Matches the documented intent. |

Class D (a genuinely floating, un-awaited `logAction`) **does not occur in this repository**. Every bare
`logAction(` I checked is `withOrg(org, (tx) => logAction(...))` — an arrow that *returns* the promise, so
Prisma awaits it (`src/app/api/gmail/send/route.ts:173-174`, `src/app/api/settings/route.ts:97-107`,
`src/app/api/members/route.ts:105-115`, `src/app/api/invitations/route.ts:119-129`,
`src/lib/verify-agent/run.ts:102-114`, `src/lib/recon-agent/run.ts:277-289`,
`src/app/api/ar-agent/run/route.ts:73-86`, `src/app/api/loads/inspections/send/route.ts:142-155`).
Scenario D is reported only because it is the failure the next refactor would introduce.

---

## 3. One complete money path, end to end

**Do audit and effect share a transaction? Yes — and that is precisely why the fail-open swallow is unsafe.**

`POST /api/recon-agent/[id]/decide` → `decideReconAction` (`src/lib/recon-agent/decide.ts:110`):

| Step | Location | In the tx? |
|---|---|---|
| open the RLS-scoped tx | `decide.ts:114` `return withOrg(orgId, async (tx) => {` | — |
| read the card | `decide.ts:115-118` | yes |
| live re-derive the match | `decide.ts:174` `computeMatchesInTx` | yes |
| guarded `Proposed → Approved` flip | `decide.ts:191` `flipGuarded` | yes |
| **the money write** | `decide.ts:228` `markPaidTx(tx, orgId, {...})` → `src/lib/financials/mark-paid.ts:171` `tx.financials.updateMany({ ..., invoiceStatus: "Paid", paidAmountCents })` | yes |
| consume the evidence | `decide.ts:245` `consumeEvidence` | yes |
| **the audit row (LAST statement)** | `decide.ts:263-275` `await logAction(actor, { action: "recon_agent.marked_paid", ... }, tx)` | yes |
| return | `decide.ts:277` `return { kind: "approved" }` | — |
| HTTP response | `src/app/api/recon-agent/[id]/decide/route.ts:56-57` `return NextResponse.json({ ok: true, status: "Approved", ... })` | — |

The docstring at `decide.ts:106-108` states the intent exactly: *"All work is inside ONE withOrg tx so the
live re-derive, the guarded flip, the money write, the evidence consume, and the audit row commit atomically."*
The atomicity is real. What is broken is that **`logAction` is the one participant in that atomic unit that is
allowed to fail without telling anyone** — and because it is last, its failure poisons the commit rather than
merely omitting a row.

**Failure walk-through.** Audit insert is rejected (RLS `WITH CHECK`, a deadlock, a statement timeout, a
transient Neon error) → `logAction` swallows it, emits one Sentry event tagged `scope: "audit.logAction",
extra: { action: "recon_agent.marked_paid" }` → `decideReconAction` returns `{ kind: "approved" }` →
`prisma.$transaction` issues `COMMIT` on an aborted transaction, Postgres answers `ROLLBACK`, no error →
the route returns **`200 {ok:true,status:"Approved"}`**. In the database: the card is still `Proposed`, the
invoice is still unpaid, the payment evidence is still unconsumed, and there is no audit row. The operator sees
"Approved". The next recon run re-proposes the same card. **Nothing in the product ever reports a failure.**

Note the asymmetry against the same file's deliberate design: `decide.ts:196-199` and `decide.ts:219-223`
*throw* to force a rollback when the data is corrupt, and `ReconRefusal` (`decide.ts:288-297`) exists purely so a
`markPaidTx` refusal rolls the tx back and surfaces a typed 422. Every other participant fails loudly and by
design. Only the audit fails silently — and it takes all of them with it.

### Would anyone ever know?

- **The application: no.** Every Class-A caller returns its success value.
- **The database: no.** Nothing is written, so there is no anomalous row to find.
- **The user: no.** 200s, "Approved", "Paid", "Finalized", "Statement sent".
- **Reconciliation counters: actively lie.** `src/lib/qbo/invoice-sync.ts:510` runs `markedPaid++` after the
  rolled-back tx; `src/app/api/cron/billing/route.ts:198-210` reports `promoted`/`demoted` counts from a
  discarded write; `src/lib/ar-agent/execute.ts:797` runs `if (res.recorded) completed += 1`.
- **Sentry: partially, and misleadingly.** One event, `scope: "audit.logAction"`, carrying only the action
  string. It says *"an audit row failed"*. It does not say *"and the payment/settlement/QBO link that shared
  its transaction was discarded"*. A responder triaging it as a logging nuisance would be following the
  message. And `src/lib/observe.ts:5-6` states Sentry is inert without `SENTRY_DSN`.

This is DEFECT_LOG class **C-7 · Non-idempotent / fabricated-success side effect**, systemically, at 32 sites.

---

## 4. Exposure count — the size of the Phase 4 work item

`grep -rn` over `src/`, excluding `*.test.*` and `src/lib/audit.ts`: **116 `logAction` call sites across 83 files.**
Of those, **40 are on a money or outbound path.**

### 4.1 Class A — audit last inside the effect's own transaction (32 sites) — silent rollback + fabricated success

| # | Site | Action | What is silently discarded while the caller reports success |
|---|---|---|---|
| 1 | `src/app/api/loads/route.ts:565` | `load.update` | The web PUT money edit (gross/pay/paid/invoiceStatus/driver). Returns `updated` (`:575`), then DMs the driver about an assignment that did not persist (`:587`). |
| 2 | `src/lib/recon-agent/decide.ts:263` | `recon_agent.marked_paid` | Card flip + `markPaidTx` + evidence consume. Traced in full above. |
| 3 | `src/lib/mobile/finance-mutations.ts:205` | `load.markPaid` | `markPaidTx` **and** the `MobileFinanceCommand` idempotency row (`:192`). Returns `{ ok: true, result }` (`:219`). |
| 4 | `src/lib/qbo/invoice-sync.ts:490` | `financials.paid.qbo_sync` | The robot mark-paid at `:468`. `markedPaid++` at `:510` still counts it. |
| 5 | `src/lib/telegram/bot.ts:331` | `financials.paid.bot` | The Telegram `paid:` flip at `:302-312`. Returns `{ updated: res.count }` (`:351`). |
| 6 | `src/lib/telegram/bot.ts:386` | `financials.snooze.bot` | AR due-date snooze. |
| 7 | `src/app/api/settlements/read-create.ts:232` | `settlement.create` | The whole driver statement + its lines (`:210-228`). Returns `settlementResponse(created)`. |
| 8 | `src/app/api/settlements/route.ts:341` | `settlement.finalize`/`void`/`paid` | The payroll status transition at `:335`. Returns `{ row, finalized }`. |
| 9 | `src/app/api/invoices/void/route.ts:50` | `invoice.void` | The void. |
| 10 | `src/lib/invoice.ts:243` | `invoice.create` | The `AppConfig` invoice-number sequence bump (`:200-206`) **and** the `Invoiced` claim (`:222`). Then `:279` pushes to **QuickBooks** using `_finId` for an invoice that does not exist locally, and the sequence did not advance, so the next invoice reuses the number. |
| 11-13 | `src/app/api/deduction-plans/route.ts:88, :132, :153` | `deductionPlan.create/cancel/update` | Driver deduction plans. |
| 14-15 | `src/app/api/recurring-deductions/route.ts:79, :135` | `recurringDeduction.create/update` | Recurring driver deductions. |
| 16 | `src/lib/mobile/cod-server.ts:290` | `cod.report` / `cod.report.amend` | The driver's COD cash attestation (`:279-288`). Returns the saved collection. |
| 17 | `src/lib/mobile/expense-server.ts:220` | `expense.submit` | The `DriverExpense` create (`:204`). |
| 18 | `src/lib/mobile/expense-server.ts:299` | expense approve/reject | The expense decision. |
| 19 | `src/app/api/cron/billing/route.ts:201` | `billing.overdue_derived` | Both Overdue promote/demote `updateMany`s (`:198-199`); the cron still reports the counts. |
| 20 | `src/lib/p6/split-order.ts:262` | `order.split.confirm` | The order split (money redistributed across loads). |
| 21 | `src/lib/p6/vehicle-writer.ts:282` | `order.vehicles.replace` | The vehicle/money normalization write. |
| 22 | `src/lib/ar-agent/execute.ts:677` | `ar_agent.dunning_executed` | **The email is already out** (`:544` `sendEmail`, outside any tx). The tx holds N `DunningEvent` rows + the `Sending → terminal` flip (`:652-675`). See §4.4. |
| 23 | `src/lib/invoice-resend.ts:89` | `invoice.resend` | The `NotificationLog` **success** row (`:86`). Returns `true` (`:97`) — the broker has the invoice, the ledger says it was never delivered. |
| 24 | `src/lib/statement-resend.ts:46` | `settlement.statement.send` | The statement-delivery success row (`:38`). Returns `true` (`:55`). |
| 25 | `src/lib/report-email.ts:95` | `report.email` | The report-send success row (`:92`). The surrounding `try/catch` at `:103` **never fires** because nothing throws. |
| 26 | `src/lib/gmail/customer-update-settlement.ts:75` | `gmail.customer_update.sent` | **The Gmail message is already sent** (`gmailMessageId` is an input). The tx holds the `Processing → Sent` flip (`:53-73`). Returns `true` (`:87`) while the row stays `Processing` — eligible for a lease retry and a **duplicate send**. |
| 27 | `src/lib/mobile/operations-messaging.ts:202` | `operations.message.send` | The conversation + `OperationsMessage` (`:187`). (In-app messaging, not an external transport.) |
| 28 | `src/lib/qbo/bill-sync.ts:508` | `settlement.qbo_push` | **The Bill already exists in QuickBooks.** The tx holds the `qboBillId` + `Synced` stamp (`:479-491`). Silent rollback leaves `qboBillId = NULL`, so the next cron pushes a **second Bill** — the exact double-pay the file's own docstring at `:461-470` was written to prevent. |
| 29 | `src/lib/qbo/bill-sync.ts:209` | `driver.qbo_vendor_linked` | The QBO vendor link after the vendor exists in QBO. |
| 30 | `src/lib/qbo/class-sync.ts:134` | `driver.qbo_class_linked` | The QBO class link after the class exists in QBO. |
| 31 | `src/lib/qbo/sync-health.ts:273` | `qbo.retry` | The retry-budget reset that gates re-push. |
| 32 | `src/lib/qbo/sync-health.ts:318` | `qbo.refs_reset` | The QBO reference reset. |

### 4.2 Class B — audit followed by more tx work → loud 500 (2 sites)

| Site | Evidence it is safe |
|---|---|
| `src/app/api/settlements/lines/route.ts:110` | structural scan: `txWritesBefore=4`, next statement `const updated = await tx.settlement.findFirst({` — that read hits `current transaction is aborted` and the route 500s. |
| `src/app/api/settlements/recurring-lines/route.ts:55` | `txWritesBefore=2`, next statement `const updated = await tx.settlement.findFirst({`. Same. |

These two are **correct today by accident of statement ordering**, not by design. Any tidy-up that moves the
audit to the end converts them into Class A. That is a real regression risk worth a comment or a lint rule.

### 4.3 Class C — audit alone in its own tx after a non-transactional effect (6 sites) — true fail-open

The effect already happened outside any transaction, so only the audit row is lost. This is the behaviour the
`FAIL-OPEN` docstring actually describes, and it is defensible.

| Site | External effect that already happened |
|---|---|
| `src/app/api/gmail/send/route.ts:174` | Gmail API send completed at `:168` (`sent.id`, `sent.threadId`). |
| `src/app/api/loads/inspections/send/route.ts:143` | Telegram send completed before `:141`. |
| `src/app/api/drivers/invite/route.ts:89` | Telegram invite. |
| `src/app/api/drivers/invite/route.ts:157` | Telegram disconnect. |
| `src/app/api/invitations/route.ts:120` | Invitation created + email sent (`emailed`). |
| `src/app/api/invitations/route.ts:154` | Invitation revoked. |

### 4.4 One partial mitigation, and why it does not hold

`src/lib/ar-agent/execute.ts` is the only place that anticipated a finalize failure. `:557-580`:

```ts
  try {
    await finalizeSend(orgId, { ... });
  } catch (e) {
    // The decision executed (and a trusted-path email may already be OUT), but the
    // ledger/status recording failed. The row stays "Sending" ... reconcileSendingActions
    // completes the recording next run WITHOUT re-sending. Never swallow silently ...
    captureError(e, { scope: "ar-agent.execute.finalize", ... });
    return { actionId, status: "Sending", outcome, skippedReason: "finalize_failed_pending_reconcile" };
  }
```

**The swallowed audit failure defeats this recovery.** `finalizeSend` does not throw — it resolves with
`{ recorded: true }` (`:700`). So the `catch` never runs, `skippedReason` is never set, and the caller returns
the terminal status (`:581`). The reconciler *would* still find the row (it queries `status: "Sending"`,
`:723`) — but a persistent audit-write failure makes `reconcileSendingActions` fail identically and report
`completed += 1` (`:797`) on every run, forever. The design's own safety net is disarmed by the very failure
it was built for. The plan already flags `reconcileSendingActions` as a Phase 4 rework target (§9, §18);
this is a concrete reason why.

---

## 5. What would realistically make an audit insert fail in production

Named so the Phase 4 fix is not built against an imaginary trigger:

1. **RLS `WITH CHECK` denial** — reproduced in §2.4. Fires whenever `actor.orgId` differs from the `withOrg`
   GUC. `audit.ts:114-119` already names this as the reason `tx` is required. Every `systemActor(orgId, ...)`
   and every synthetic actor (`tmaAuditActor`, `src/lib/require-tma.ts:65-68`) is a place where those two
   org ids are derived separately and could diverge.
2. **Statement timeout / P2028** — `withOrg` sets a 15s tx timeout (`with-org.ts:72`). A long money tx that
   crosses it fails on whichever statement is executing; if that is the audit insert, this path is taken.
3. **Deadlock or serialization failure** on `AuditLog` under concurrent writes.
4. **Transient Neon/pooler faults** — the class `src/lib/db.ts:65-95` documents at length for the connect path.
5. **A malformed `changes` payload** — `JSON.stringify(maskSecrets(...))` at `audit.ts:136` on a value
   containing a `BigInt` or a circular reference throws *before* the insert; same catch, same outcome.

---

## 6. UNVERIFIABLE-WITHOUT-PROD

I cannot reach the production database (`.env` is read-denied) and did not attempt to. Three questions need
production data. Exact queries for the coordinator:

1. **Has this already fired?** Search Sentry for `scope:"audit.logAction"` over the full retention window.
   Any hit is a candidate silent rollback; the `extra.action` field names which path.
   If `SENTRY_DSN` is unset in production, this signal never existed — check that first, because it decides
   whether "we have never seen it" is evidence or an artefact.
2. **Grep the Vercel log drain** for `{"level":"error","scope":"audit.logAction"` (the exact literal
   `console.error` shape from `src/lib/observe.ts:21-28`). This survives even with Sentry inert.
3. **Look for the residue.** A Class-A silent rollback on the recon path leaves a card that was decided in the
   UI but is still open in the database. Run on prod (read-only):

   ```sql
   SELECT a.id, a."actionType", a.status, a."decidedBy", a."decidedAt"
   FROM "AgentAction" a
   WHERE a.agent = 'recon' AND a."decidedAt" IS NOT NULL AND a.status = 'Proposed';
   ```

   and the QBO double-push candidate:

   ```sql
   SELECT id, "statementNumber", status, "qboStatus", "qboBillId"
   FROM "Settlement"
   WHERE status IN ('Finalized','Paid') AND "qboBillId" IS NULL AND "qboStatus" = 'Synced';
   ```

   Non-zero rows on either query are direct evidence the mechanism has fired in production. Zero rows is not
   proof of absence — a Class-A rollback usually leaves *no* residue at all.

---

## 7. Bearing on the Phase 4 gate

The gate (plan §0.1) requires "critical audit is fail-closed for high-impact paths" before Phase 4. Plan
§9 line 710-712 already specifies the shape and it is the right one — but this measurement changes the
priority and adds one requirement the plan does not currently state.

**Size of the work item: 32 Class-A sites must become fail-closed, 2 Class-B sites must be pinned against
regression, 6 Class-C sites may keep the fail-open logger.** `critical-audit.ts` does not exist; all 32 are
greenfield conversions.

Three things this measurement adds to the plan's framing:

1. **This is not only a Phase-4-agent concern.** All 32 sites are shipped production code today, reachable by
   the web app, the Telegram bot, the mobile app, and four crons. The Needs-attention agent does not introduce
   the exposure; it inherits it.
2. **"Fail-closed" must mean the caller sees the failure, not merely that the row is required.** Making the
   audit throw is necessary but not sufficient: today the transaction is *already* effectively fail-closed at
   the database (nothing commits) and the bug is entirely that the **caller is told it succeeded**. A
   `critical-audit.ts` that throws fixes this correctly — provided no caller wraps it in a `catch` that
   returns success. That is the specific review item for every one of the 32 conversions.
3. **The external-send sites need the plan's `Unknown` outcome, not a rollback.** Sites 22, 26 and 28
   (`ar-agent/execute.ts:677`, `gmail/customer-update-settlement.ts:75`, `qbo/bill-sync.ts:508`) have already
   performed an irreversible external effect before the audit runs. Rolling their transaction back is what
   creates the duplicate send and the duplicate QBO Bill. Plan §9 line 712 already prescribes exactly this
   ("the provider attempt is durably retained as `Unknown`, the queue shows reconciliation required, and no
   success response or automatic retry is allowed") — this document is the live proof that those three sites
   are the ones that need it, and `qbo/bill-sync.ts` should be added to the plan's Resend-focused list because
   its failure mode is a duplicated driver payment.

---

## Appendix — commands and artefacts

- Repro scripts (scratchpad, not in the repo):
  `/private/tmp/claude-501/-Users-usaidkhujaev-BillingClerk/27a8e09f-b0fe-4dc3-b997-4863041cfa10/scratchpad/risk3-repro.mjs`
  (scenarios A/B) and `risk3-repro2.mjs` (scenarios C/D).
- Database: local throwaway `postgresql://usaidkhujaev@localhost:5433/na_clean` (owner) and
  `postgresql://rls_probe:probe@localhost:5433/na_clean` (NOBYPASSRLS). **No production access, no writes to
  any production system, no `git` command, no migration, no change to any file under `src/`, `prisma/`,
  `scripts/`, `e2e/` or `apps/`.**
- Call-site census: `grep -rn "logAction(" --include="*.ts" src/` minus `*.test.*` and `src/lib/audit.ts`
  → **116 sites / 83 files**; the money/outbound subset was classified by opening 27 of the 40 sites and by a
  structural scan (enclosing `withOrg`/`$transaction` opener, count of `await tx.*` writes before the audit,
  and the next statement after it) for the remainder.
- `src/lib/critical-audit.ts`: **does not exist.**
