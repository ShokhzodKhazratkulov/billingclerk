# Phase 0 — Risk 1: `markPaidTx` read-then-update concurrency

**Plan reference:** `docs/NEEDS_ATTENTION_AGENT_IMPLEMENTATION_PLAN.md` §0.1 risk 1 —
*"`markPaidTx` appears to read and then update without a row lock/exact CAS and without
branching on the affected-row count."*

**Verdict: CONFIRMED — and the risk statement understates it in one respect and overstates
it in another.**

- **Understates it:** branching on the affected-row count would *not* have fixed anything.
  I ran the race; **both** concurrent updates returned `UPDATE 1`. A count check against the
  current `WHERE` clause is a no-op, because the clause is `(id, orgId)` — columns nothing
  in the race mutates. The missing thing is a **CAS predicate inside the `WHERE`**, not a
  count branch outside it.
- **Overstates it:** the window is **not** reachable from every caller. Two of the five
  payment writers independently close it with a `SELECT … FOR UPDATE` on the `Load` row
  before they read. The reconciliation-agent path, the QBO payment sync, and the audit
  script do not, and those are where the money is actually lost.

**Additional confirmed defect found while proving this,** not named in the plan: the
"append-once `paidDate`" and "fill-only-if-empty `paymentReference`" guards
(`mark-paid.ts:155`, `:158-160`) are computed from the stale read and are therefore **not
atomic**. In the reproduction, the loser's update silently overwrote a `paymentReference`
that the guard is documented to never overwrite. Separately, `markPaidTx` **fabricates its
`after` snapshot from the pre-read** (`mark-paid.ts:173-178`) rather than reading the row
back, so the audit row asserts a ledger state the ledger never held.

**Environment:** local throwaway Postgres 16.13, `localhost:5433/na_clean`, full migration
history, `default_transaction_isolation = read committed`. Race sessions ran as the
`rls_probe` login (`rolsuper = f`, `rolbypassrls = f`) with `app.current_org` set exactly as
`withOrg` sets it. No production database was contacted; `.env` is read-denied to this agent.

---

## 1. What the code actually does

### 1.1 The helper: read, then blind update, count discarded

`src/lib/financials/mark-paid.ts`

```
118   const fin = await tx.financials.findFirst({
119     where: { id: financialsId, orgId },
...
171   await tx.financials.updateMany({ where: { id: financialsId, orgId }, data });
```

Three facts, all read directly from the file:

1. **Line 118 takes no lock.** It is a plain `findFirst`. Prisma emits `SELECT … LIMIT 1`;
   there is no `FOR UPDATE`, and Prisma's fluent API cannot emit one.
2. **Line 171 is not a CAS.** The `WHERE` is `(id, orgId)` only. There is no
   `invoiceStatus`, no `paidDate`, no version, no `updatedAt` predicate — nothing that
   encodes "the row still looks the way I read it."
3. **Line 171 discards the result.** The statement is `await tx.financials.updateMany(...)`
   with no assignment. `res.count` is never bound and never inspected.

The docstring at `mark-paid.ts:96-97` makes an explicit claim that the reproduction below
**disproves**:

> *"The row is read INSIDE this tx (RLS-governed, orgId-scoped) so there is no TOCTOU
> between the caller's live re-derive and this write — the guard sees the current row."*

Reading inside the transaction removes the TOCTOU against *the caller's own earlier reads*.
It does nothing about a **concurrent committer**, because under READ COMMITTED each
statement takes a fresh snapshot at statement start, and the window between line 118 and
line 171 is real wall-clock time.

### 1.2 The isolation level is deliberately READ COMMITTED

`src/lib/with-org.ts:64-70`:

```
    // ⚠️ isolationLevel is DELIBERATELY unset by default (Postgres READ
    // COMMITTED). The settlements route's FOR UPDATE row locks depend on it:
    // the LOSER of a lock wait must re-read the winner's COMMITTED row (fresh
    // per-statement snapshot) to see e.g. status=Finalized and no-op.
    // RepeatableRead would pin the loser to its pre-lock snapshot and silently
    // reintroduce the audit-#14 double-finalize double-draw.
```

This comment is correct and should not be changed. It also states the repository's own
intended pattern in one sentence: **take the lock, then re-read, then decide.** `markPaidTx`
does the re-read without the lock, which is the half of the pattern that does not work.

Verified live on the throwaway DB:

```
$ psql … -c "select current_setting('default_transaction_isolation');"
 current_setting
-----------------
 read committed
```

### 1.3 Nothing else closes the window at the schema level

`\d "Financials"` on the local DB (full migration history applied):

```
Indexes:
    "Financials_pkey" PRIMARY KEY, btree (id)
    "Financials_loadId_key" UNIQUE, btree ("loadId")
    "Financials_orgId_invoiceNumber_idx" btree ("orgId", "invoiceNumber")
    "Financials_orgId_invoiceNumber_key" UNIQUE, btree ("orgId", "invoiceNumber")
    "Financials_orgId_invoiceStatus_dueDate_idx" btree ("orgId", "invoiceStatus", "dueDate")
Check constraints:
    "Financials_invoiceStatus_check" CHECK ("invoiceStatus" = ANY (ARRAY['Pending','Invoiced','Sent','Overdue','Paid']))
    "Financials_money_nonneg_check" CHECK ("grossRate" >= 0 AND "driverPay" >= 0 AND "netProfit" >= 0)
```

No unique constraint, exclusion constraint, or check constraint can reject a second write of
`invoiceStatus = 'Paid'` over a row that is already `Paid`. There is **no database-level
idempotency key on a payment booking** at all. RLS is present and forced but is a tenancy
control, not a concurrency control.

### 1.4 Caller-by-caller: who closes the window and who does not

`markPaidTx` has four production call sites plus one script. I opened each.

| Caller | Lock held on the money row's `Load`/`Financials` before the read | Window closed? |
|---|---|---|
| `src/lib/mobile/finance-mutations.ts:163` (native app) | `pg_advisory_xact_lock` on `orgId:finance:requestId` (`:103`) **and** `SELECT id FROM "Load" … FOR UPDATE` (`:129-133`), then re-read (`:136`) and `markPaidIneligibleReason` → `"paid"` (`:151-157`) | **Yes** |
| `src/app/api/loads/route.ts` PUT (web Mark Paid) — does not call `markPaidTx`, but writes the same columns | `lockOrderThenLoadTx(tx, orgId, id, orderId)` at `:73` → `SELECT id FROM "Order"/"Load" … FOR UPDATE` (`src/lib/p6/load-update-guard.ts:12-22`), then **re-reads `currentLoad`** at `:74-80` | **Yes** |
| `src/lib/recon-agent/decide.ts:228` (recon approve — the agent's only money path) | **None.** `grep -rn "FOR UPDATE\|pg_advisory\|SKIP LOCKED" src/lib/recon-agent/` → *(no matches)*. The only guard is `flipGuarded` (`:309-313`), a CAS on **`AgentAction.status`**, not on the money row. `computeMatchesInTx` (`run.ts:487`) is a pure `findMany`. | **No** |
| `src/lib/qbo/invoice-sync.ts:468` (`syncPaymentsFromQbo`, cron) — does not call `markPaidTx`, writes the same columns | **None.** Candidates are read in one `withOrg` (`:434`), then each row is written in a **separate** `withOrg` (`:467`) via `tx.financials.update({ where: { id: fin.id } })` — no `orgId`, no status predicate, no lock. Window is one QBO HTTP round-trip wide. | **No** |
| `scripts/audit/book-confirmed-payments.mts:527` | Bare `withOrg`, no lock. | **No** |
| `src/lib/telegram/bot.ts:305` (bot Mark Paid) — does not call `markPaidTx` | No lock, **but** the `WHERE` carries `invoiceStatus: { not: "Paid" }` and the code branches on `res.count === 0` (`:313`) | **Partly — CAS, no lock** |

Two things follow directly from this table.

**(a) The legacy writer the helper was built to replace is stronger than the helper.**
`mark-paid.ts:2-8` says the Telegram bot is one of "three EXISTING mark-paid call sites …
DELIBERATELY NOT rewired in this PR; a follow-up should consolidate them onto this helper."
That follow-up, as the helper stands today, would be a **regression**: `bot.ts:305` has the
status CAS and the count branch that `mark-paid.ts:171` lacks.

**(b) The two paths that do lock, lock a different row than the two that do not.**
Mobile and web lock `"Load"`. Recon and QBO lock nothing. So mobile-vs-web mutually exclude,
but **recon-vs-web, recon-vs-mobile, recon-vs-QBO, and web-vs-QBO do not.** There is no
shared serialization point on a payment booking anywhere in the system.

### 1.5 Two recon cards can target one invoice

The recon card dedupe key is `(evidenceId, actionType)` (`run.ts:786-789`), **not** the
matched `Financials` id. `PaymentEvidence` identity is
`UNIQUE ("orgId","normalizedRef","amountCents","evidenceDate") NULLS NOT DISTINCT` (verified
via `\d "PaymentEvidence"`), so two evidence rows carrying the **same** remittance reference
but a different stated date or amount are both storable, both ref-match the same load, and
both produce an independently-approvable `recon_mark_paid` card. Approving both concurrently
reproduces the race entirely inside the recon agent, with no second human and no cron
involved.

---

## 2. The reproduction

Fixture: org `orgA`, load `load-race-1`, `fin-race-1` with `grossRate = 100000`
(\$1,000.00), `invoiceStatus = 'Sent'`, `paidAmountCents = NULL`, `paidDate = NULL`,
`paymentReference = NULL`.

Both sessions replay **exactly** the two statements `markPaidTx` emits, at the isolation
level `withOrg` uses, under the RLS GUC `withOrg` sets:

```sql
BEGIN;
SELECT set_config('app.current_org', 'orgA', true);
-- mark-paid.ts:118  tx.financials.findFirst({ where: { id, orgId } })
SELECT clock_timestamp(), "invoiceStatus","paidAmountCents","paidDate","paymentReference"
  FROM "Financials" WHERE id='fin-race-1' AND "orgId"='orgA' LIMIT 1;
-- mark-paid.ts:171  tx.financials.updateMany({ where: { id, orgId }, data })
UPDATE "Financials"
   SET "invoiceStatus"='Paid', "paidAmountCents"=<amount>,
       "paidDate"=<date>, "paymentReference"=<ref>
 WHERE id='fin-race-1' AND "orgId"='orgA';
COMMIT;
```

- **Session A** = a recon approve booking the evidence's measured \$1,000.00, ref
  `SUPERPAY-778`, evidence date 2026-07-30. It holds its transaction open 4 s after the
  update (a realistic stand-in for the evidence-consume + audit writes that follow at
  `decide.ts:245-275`).
- **Session B** = a human Mark Paid booking a measured \$940.00 short-pay, ref
  `WEB-OPERATOR`, dated 2026-08-02. Starts 1 s after A.

### 2.1 Result — silent lost update, both report success

```
########## A ##########
           a_read_at           | invoiceStatus | paidAmountCents | paidDate | paymentReference
-------------------------------+---------------+-----------------+----------+------------------
 2026-08-04 11:31:57.863558-04 | Sent          |                 |          |
UPDATE 1
         a_updated_at
-------------------------------
 2026-08-04 11:31:57.865749-04
COMMIT

########## B ##########
           b_read_at           | invoiceStatus | paidAmountCents | paidDate | paymentReference
-------------------------------+---------------+-----------------+----------+------------------
 2026-08-04 11:31:58.887572-04 | Sent          |                 |          |
UPDATE 1
         b_updated_at
-------------------------------
 2026-08-04 11:32:01.873952-04
COMMIT

########## FINAL ROW ##########
     id     | invoiceStatus | paidAmountCents |      paidDate       | paymentReference
------------+---------------+-----------------+---------------------+------------------
 fin-race-1 | Paid          |           94000 | 2026-08-02 00:00:00 | WEB-OPERATOR
```

Read the timestamps. B's `findFirst` at `11:31:58.887` — **1.02 s after A's read and
2.99 s before A's commit** — returned `Sent / NULL / NULL / NULL`. B therefore computed
`stampPaidDate = true` (`mark-paid.ts:155`) and `currentRefEmpty = true` → `writeRef = true`
(`:159-160`), exactly as the code intends for a virgin row. B's `UPDATE` then blocked ~2.99 s
on A's row lock, and when A committed, Postgres re-evaluated B's `WHERE (id, orgId)` against
A's new row version, found it still matched, and applied the update.

Postgres did exactly what READ COMMITTED promises. **Nothing detected anything.**

- Neither session errored. No serialization failure — there cannot be one at READ COMMITTED.
- **Both statements returned `UPDATE 1`.** Adding `if (res.count === 0)` to
  `mark-paid.ts:171` would have changed nothing, because the count was 1 for the loser too.
- Session A's booking is gone: its amount, its `paidDate`, and its `paymentReference` were
  all overwritten.
- The row is **not** double-booked in the sense of two `Paid` rows — the corruption is
  worse-shaped than that. See §3.

### 2.2 Contrast A — the CAS the Telegram bot already ships **does** catch it

Identical interleaving; B's `WHERE` gains `AND "invoiceStatus" <> 'Paid'` — the literal
predicate at `telegram/bot.ts:305`:

```
           b_read_at           | invoiceStatus | paidAmountCents | paidDate | paymentReference
-------------------------------+---------------+-----------------+----------+------------------
 2026-08-04 11:32:37.823229-04 | Sent          |                 |          |
UPDATE 0
         b_updated_at
-------------------------------
 2026-08-04 11:32:40.822911-04

########## FINAL ROW ##########
     id     | invoiceStatus | paidAmountCents |      paidDate       | paymentReference
------------+---------------+-----------------+---------------------+------------------
 fin-race-1 | Paid          |          100000 | 2026-07-30 00:00:00 | SUPERPAY-778
```

`UPDATE 0`. The loser is now **detectable**, and A's booking survives intact. This is the
whole fix, and the repository already contains it — in the writer the helper was meant to
replace.

### 2.3 Contrast B — the `FOR UPDATE` the mobile/web paths already ship also catches it

Identical interleaving; B takes `SELECT id FROM "Financials" … FOR UPDATE` before its read,
which is the shape of `finance-mutations.ts:129-133` and `p6/load-update-guard.ts:18-22`
applied to the money row:

```
       b_lock_wait_start
-------------------------------
 2026-08-04 11:32:41.934138-04
       b_read_after_lock       | invoiceStatus | paidAmountCents |      paidDate       | paymentReference
-------------------------------+---------------+-----------------+---------------------+------------------
 2026-08-04 11:32:44.906454-04 | Paid          |          100000 | 2026-07-30 00:00:00 | SUPERPAY-778
```

B blocked 2.97 s, and the re-read **after** the lock was granted saw A's committed row —
`Paid`, \$1,000.00, `SUPERPAY-778`. `markPaidIneligibleReason` (`src/lib/mark-paid-eligibility.ts:48`)
returns `"paid"` for that state, so the mobile path refuses and returns
`{ ok: false, reason: "ineligible", detail: "paid" }`. This is precisely the
"loser re-reads the winner's committed row" behaviour that `with-org.ts:65-70` says READ
COMMITTED exists to preserve.

---

## 3. Consequence in money terms

**Scenario, using the reproduction's numbers.** Invoice `INV-RACE-1`, gross \$1,000.00.
A SuperPay remittance for \$1,000.00 (ref `SUPERPAY-778`, dated 2026-07-30) is sitting as a
`recon_mark_paid` card. At 11:31:57 an admin approves it. At 11:31:58 — one second later —
a colleague in Billing marks the same invoice Paid for the \$940.00 that actually landed in
the bank after the factoring fee (ref `WEB-OPERATOR`, dated 2026-08-02).

**What the ledger holds afterwards:** one row — `Paid / $940.00 / 2026-08-02 / WEB-OPERATOR`.

**What the operator sees:** two green success confirmations. The recon inbox shows the card
as **Approved**. The billing view shows the invoice as **Paid**. Nothing anywhere says a
booking was discarded.

**What is actually wrong, in four distinct ways:**

1. **A booking is silently lost.** The \$1,000.00 recon booking never reached the ledger.
   The operator was told it did.
2. **The evidence is consumed against a booking that did not happen.**
   `decide.ts:245` runs `consumeEvidence` after `markPaidTx` returns, in the same
   transaction, and it commits. `PaymentEvidence.status` becomes `consumed` with
   `matchedFinancialsId` set. That evidence will never be re-offered by a future sweep, so
   the discrepancy is **not self-healing** — the remittance is permanently retired against a
   write that was overwritten.
3. **The audit trail records a state the ledger never held.** `markPaidTx` builds its
   `after` snapshot from the stale pre-read (`mark-paid.ts:173-178`) instead of reading the
   row back. Session A's `recon_agent.marked_paid` audit row
   (`decide.ts:248-275`, via `moneyEditChanges`) therefore asserts
   `after: { paidAmountCents: 100000, paymentReference: "SUPERPAY-778", paidDate: 2026-07-30 }`.
   That state existed for 2.99 s and was then erased. An accountant reconstructing the
   invoice from the audit log will read two mutually inconsistent "after" states and be
   unable to tell which one the books took.
4. **Two documented invariants are violated.** `paidDate` "stamps append-once"
   (`mark-paid.ts:23`, `:152-155`) and `paymentReference` "fills only-if-empty … never
   overwrites a real ref" (`mark-paid.ts:24`, `:156-160`). In the reproduction B overwrote
   both. The guards are logically correct and evaluated against a stale snapshot, which
   makes them advisory rather than enforced — **DEFECT_LOG class C-2, display-only guard not
   enforced**, in its server-side form.

**Reverse the order** (web first, recon second) and the loss is the operator's measured
\$940.00, replaced by the agent's \$1,000.00. The invoice then reads fully collected when
\$60.00 is still outstanding, and AR stops chasing it. Same mechanism, opposite sign,
and this direction produces a **revenue-recognition error**, not just an audit-trail error.

**Scale:** this is a race, so it needs two writes inside the same few-second window on the
same invoice. Two of the four unlocked writers are **unattended crons** — `syncPaymentsFromQbo`
and the recon sweep — which means the window does not require two humans to collide; it
requires one human to act while a cron is running. `syncPaymentsFromQbo` holds its window
open across a QBO HTTP round-trip per row (`invoice-sync.ts:449-467`), which is the widest
window in the system.

---

## 4. What is NOT the problem — so Phase 4 does not fix the wrong thing

- **Not the isolation level.** READ COMMITTED is correct and deliberate
  (`with-org.ts:64-70`); `RepeatableRead` would reintroduce the audit-#14 double-finalize
  bug that comment names. Do not touch it. The fix is a predicate, not an isolation level.
- **Not the affected-row count on its own.** Proven in §2.1: both writers got `UPDATE 1`.
  A count branch is only meaningful once the `WHERE` carries a CAS predicate.
- **Not the mobile app.** `finance-mutations.ts:103` + `:129-133` + `:151-157` genuinely
  close it (proven by §2.3's mechanism). The idempotency-key advisory lock additionally
  makes a retry of the *same* `requestId` a true no-op. This path is a model, not a bug.
- **Not the web PUT against another web PUT.** `loads/route.ts:73` locks then re-reads.
  It is exposed only to the writers that take no lock at all.
- **Not RLS.** Tenancy held throughout; the race ran as a `NOBYPASSRLS` login with the GUC
  set and never crossed an org boundary.
- **Not the unit tests' fault for missing it.** `mark-paid.test.ts` drives an in-memory fake
  store; a single-threaded fake cannot express two overlapping snapshots. This class is
  **only** catchable by a live two-connection test. That is the standing prevention worth
  adding, not another unit test.

---

## 5. What would settle it, and what needs production

Nothing in this report needs production data — the defect is structural and was reproduced
end-to-end locally. Two questions remain that only production can answer, and both are about
**blast radius, not existence**:

1. **UNVERIFIABLE-WITHOUT-PROD — has it already fired?** Query for invoices whose audit
   trail contains two `after` money states that disagree with the stored row:

   ```sql
   SELECT a."entityId",
          count(*) AS money_writes,
          min(a."createdAt") AS first_write,
          max(a."createdAt") AS last_write,
          max(a."createdAt") - min(a."createdAt") AS span,
          f."paidAmountCents" AS ledger_now,
          f."paymentReference" AS ref_now
     FROM "AuditLog" a
     JOIN "Financials" f ON f.id = a."entityId"
    WHERE a.action IN ('recon_agent.marked_paid','load.markPaid',
                       'financials.paid.bot','financials.paid.qbo_sync',
                       'financials.mark_paid')
      AND a."entityType" = 'Financials'
    GROUP BY a."entityId", f."paidAmountCents", f."paymentReference"
   HAVING count(*) > 1
    ORDER BY span ASC;
   ```

   Rows with a **small `span`** (seconds/minutes) and more than one money write are lost-update
   candidates. Cross-check each against `PaymentEvidence.status = 'consumed'` rows whose
   `matchedFinancialsId` points at that `Financials` but whose `amountCents` does not equal
   the stored `paidAmountCents` — that pair is the signature of consequence #2 above.

2. **UNVERIFIABLE-WITHOUT-PROD — deployed commit + API build.** The plan's Phase 0 handback
   requires the deployed commit / API build / DB identity be recorded alongside this finding.
   I am forbidden from running git and cannot reach production; the coordinator must stamp
   this report with them.

---

## 6. Recommendation for the Phase 4 gate

The Phase 4 gate text is *"payment booking is concurrency-safe across every writer."* This
report supports that gate with three concrete requirements, in priority order:

1. **Put the CAS in the `WHERE`.** `mark-paid.ts:171` must carry the before-image it read —
   at minimum `invoiceStatus`, and ideally `paidDate` and `paymentReference` too, so the
   append-once and fill-only-if-empty guards become enforced rather than advisory — and must
   branch on `res.count === 0` with a typed `concurrent_modification` refusal that the recon
   route surfaces as a 409, in the shape `decide.ts:299-314` already uses for the card flip.
   §2.2 is the proof this works.
2. **Give the money row one serialization point.** Every payment writer must take the *same*
   lock before it reads. Today mobile and web lock `"Load"`, recon and QBO lock nothing.
   Either extend `lockOrderThenLoadTx` into `markPaidTx` itself, or lock `"Financials"` there
   directly. §2.3 is the proof this works. Note that (1) and (2) are complementary, not
   alternatives: the lock makes the loser *wait and re-read*; the CAS makes the loser *fail
   loudly* if some future writer forgets the lock.
3. **Read the row back for the `after` snapshot.** `mark-paid.ts:173-178` must not synthesize
   `after` from the pre-read. The audit row is the artifact an accountant trusts; it must
   report what the ledger holds, not what the caller intended.

Also flag, out of scope but adjacent and found while proving this: `syncPaymentsFromQbo`
(`invoice-sync.ts:468-469`) writes `tx.financials.update({ where: { id: fin.id } })` with
**no `orgId` in the predicate** and no status guard, from a candidate list read in a
different transaction. It is the widest-window and least-guarded money writer in the system,
and the plan's "every payment writer" inventory should carry it explicitly.

---

## Appendix — reproduction artifacts

Scripts are in the session scratchpad (outside the repo; nothing under `src/`, `prisma/`,
`scripts/`, `e2e/` or `apps/` was created, edited or deleted, and no git command was run):

- `fixture.sql` — creates `orgA` / `load-race-1` / `fin-race-1`, grants to `rls_probe`
- `exp2_A.sql` — session A, verbatim `markPaidTx` statement pair
- `exp2_B.sql` — session B, verbatim `markPaidTx` statement pair (the race)
- `exp3_B.sql` — session B with the `bot.ts:305` status CAS (the fix, proven)
- `exp4_B.sql` — session B with `FOR UPDATE` (the mobile/web shape, proven)

Runner (all four experiments reset the row to `Sent / NULL / NULL / NULL` first):

```bash
psql "$OWNER" -c "SELECT set_config('app.p6_canonical_write','on',false);
                  UPDATE \"Financials\" SET \"invoiceStatus\"='Sent', \"paidAmountCents\"=NULL,
                  \"paidDate\"=NULL, \"paymentReference\"=NULL WHERE id='fin-race-1';"
( psql "$RLS_PROBE" -f exp2_A.sql ) &
( sleep 1; psql "$RLS_PROBE" -f exp2_B.sql ) &
wait
```

The fixture row is left in place on `na_clean` so the coordinator can re-run any experiment
without rebuilding it.
