# Agent Inbox — the frozen contract (C0)

**Status: FROZEN as of 2026-08-18 (R2).** This document is signed before schema,
and the schema is built to it. Everything below is a rule the code must obey, not
a description of code that exists — at R2 the spine tables exist and **nothing
reads or writes them**.

The machine-readable half of this contract is
[`src/lib/inbox/contract.ts`](../src/lib/inbox/contract.ts) (`ITEM_STATES`,
`TERMINAL_STATES`, `COMMAND_STATES`, `EFFECT_LOCALITIES`, `inboxDedupeKey`). That
module has **zero server imports** by law (DEFECT_LOG C-8) so the same vocabulary
can be shared with `"use client"` components later without dragging `db`/`pg`
into the browser bundle.

The database half is
[`prisma/migrations/20260818230000_inbox_spine/migration.sql`](../prisma/migrations/20260818230000_inbox_spine/migration.sql),
and `src/lib/inbox/spine-schema.db.test.ts` asserts — against a real Postgres —
that the two halves still agree.

---

## 0. The sentence this whole design exists to honour

> **LangGraph's checkpointer is NOT exactly-once — it has no idempotency key, no
> CAS against domain state, and no honest `Unknown` terminal. The command ledger
> is never redundant.**

A checkpoint records *what a graph was thinking*. It does not record *what
happened to the money*. Every claim of "the graph will resume and finish the job"
is a claim about a process that can be killed between an irreversible side effect
and the write that remembers it. `InboxCommand` is the row that survives that
window, and no amount of graph machinery replaces it.

The load-bearing corollary, which is what makes the whole cutover affordable:
**money is not in the spine.** Bookings live in `Financials`, sends in
`DunningEvent`, load corrections in `Load`. Reverting the spine loses the queue's
*memory of which cards were decided*; it cannot lose, double, or un-book a dollar.
Before the flip release lands, a reviewer must be able to name, for **every**
registered action, the domain table its effect lands in. **Any action whose only
durable trace is `InboxCommand` blocks the cutover.**

---

## 1. Item state machine

```
                 ┌────────────► Escalated ────────┐
                 │  (aged; promotes a tier)        │
   (intake)      │                                 ▼
  ──────────► Open ──► Processing ──► (observed) ──► Resolved   ← TERMINAL
                 │        │  ▲                        │
                 │        │  └── command failed ──────┘ (reopen: observation
                 │        ▼                                contradicts closure)
                 │      Blocked  (precondition the system cannot clear)
                 │
                 └──► Suppressed (SNOOZE WITH A REASON, until suppressedUntil)
```

| State | Meaning | Holds dedupe slot? |
|---|---|---|
| `Open` | derived, undecided, visible | **yes** |
| `Processing` | a command holds it; not re-decidable | **yes** |
| `Escalated` | past the escalation window; promotes a tier, never expires | **yes** |
| `Blocked` | a precondition the system cannot clear itself (`blockedReason`) | **yes** |
| `Suppressed` | snoozed until `suppressedUntil`, with `suppressReason` | **yes** |
| `Resolved` | **the only terminal state** | no |

### 1.1 TERMINAL_STATES is a pinned list, not a convention

```ts
export const TERMINAL_STATES = ["Resolved"] as const;
```

This list is load-bearing in three places that must move together:

1. the two hand-written partial uniques, whose predicate is `"state" <> 'Resolved'`;
2. the executor, which may only write `Resolved` from an **observed domain read**;
3. `spine-schema.db.test.ts`, which asserts the constant equals `['Resolved']`
   **and** re-reads the migration's SQL text (comments stripped first) to confirm
   both indexes still carry the matching predicate.

**Why `<>` and not an explicit `IN (...)` list.** The states that must *hold* a
slot are the growing set; the terminal set is exactly one value.

* An `IN` list that forgets a newly added **non-terminal** state silently permits
  a duplicate card — invisible, and it is the 68/88 dismissed-card failure
  returning inverted.
* A `<>` predicate that forgets a newly added **terminal** state merely holds a
  slot too long, which surfaces as a *missing* card and gets reported.

Choose the loud failure. Adding a second terminal state is therefore a **contract
change**: constant, predicate and pin test move in one commit.

### 1.2 Suppression is not a no-op — this is the point

A snoozed item **keeps its dedupe slot**. If it released it, the next intake
cycle would re-derive the identical card and the snooze would do nothing, which
is precisely the behaviour that produced the 88-card queue nobody trusted.
`firstSeenAt` also survives suppression: an item that returns from a snooze keeps
accruing age, so nothing can be quietly re-aged to look fresh.

Dismissal **is** a snooze with a reason and an expiry. There is no delete.

### 1.3 `version` / `sourceFingerprint` discipline

`version` increments **only** when `sourceFingerprint` changes. Re-ranking,
exposure repricing, prune and backfill must **not** touch it — a background
reprice that bumps `version` 409s every open decision on the owner's screen.
Carried verbatim from `NeedsAttentionItem.version`
(`prisma/schema.prisma:3396-3399`). The R4 gate is a DB-backed test that reprices
500 items and asserts `max(version)` unchanged.

`executionState` (`NotStarted | Dispatched | Effected | Verified | Unverified |
Failed`) is deliberately separate from `state`: "the handler returned" is never
"the item is resolved".

---

## 2. Command state machine

```
  Processing ──► Succeeded          (effect committed AND observed)
       │
       ├──────► Failed              (effect definitively did not happen)
       │
       ├──────► Rejected            (precondition/CAS refused it; no effect)
       │
       └──────► Unknown ──► Reconciled   (remote lane only; the ONLY exit)
```

Terminal states are never re-entered. **On the local lane `Unknown` is
unreachable by construction** — the effect, the command row and the critical
audit share one commit. That is the entire reason for the two-lane split.

`@@unique([orgId, requestId])` is the idempotency key. A create-or-replay lands
on it: a P2002 there means *this exact request already happened* — a **replay**,
never a second effect. `payloadHash` includes `itemId` inside the hash, because a
measured, previously-shipped bug was a replay landing on a **different item**
(`src/lib/needs-attention/execute-command.ts:170-186`).

The reconciler's rules port unchanged from `reconcile-command.ts`:

* `Processing` + `dispatchedAt IS NULL` ⇒ `Rejected/never_dispatched`, release the item;
* `Processing` + `dispatchedAt` set ⇒ `Unknown`, **never retried**.

---

## 3. dedupeKey — one formula per producer, and it is semantic

`dedupeKey` is the **card-class identity the producing agent declares**. It is
*not* a payload hash. `proposalHash` separately carries the content hash.

| Producer | `sourceAgent` | `dedupeKey` |
|---|---|---|
| verify-agent | `verify` | `verify:v1:<loadId>:<checkType>` |
| recon-agent | `recon` | `recon:v1:<evidenceId>` |
| ar-agent (outbound dunning) | `ar` | `ar:v1:<financialsId>:dunning` |
| ar-agent (inbound reply) | `ar` | `ar:v1:reply:<messageId>` |
| pipeline watcher (R3 addition) | `watch` | `pipeline:v1:<streamKey>:<alarmType>` |

Formulas live in exactly one place, `src/lib/inbox/contract.ts`, and a test
asserts totality over the registered producer set. The pipeline row is
additive (§8, R3) — it does not change any producer or key that was signed at
R2; the C0 freeze governs new content the same way it governs old.

**Why not one hash.** The legacy system has two different dedupe rules and only
one of them is a hash:

* `20260711030000_verify_card_unique/migration.sql:28-30` — `("orgId","entityId","actionType") WHERE status='Proposed' AND agent='money-verify'`: a **semantic** rule, "one open card per load per check type", independent of payload content.
* `20260804010000_mcp_phase1_propose_dedupe/migration.sql:71-74` — `("orgId","agent","dedupeKey") WHERE "dedupeKey" IS NOT NULL AND status='Proposed'`: a **content** hash.

A single hash-shaped key cannot express the first rule: two verify runs that
extract slightly different amounts for the same `(load, checkType)` hash
differently and both get a card.

**Role of `proposalHash`.** `dedupeKey` decides *whether an open card already
exists*. `proposalHash` decides *whether that card must be updated in place*: if
an item with the same `dedupeKey` is open and the new `proposalHash` differs, the
producer **updates the existing row** and — only if `sourceFingerprint` changed —
bumps `version`. It never creates a second card.

**The two DB rules** (hand-written; Prisma `@@unique` cannot express a `WHERE`):

```sql
CREATE UNIQUE INDEX "InboxItem_open_dedupe_unique"
  ON "InboxItem"("orgId","sourceAgent","dedupeKey")
  WHERE "dedupeKey" IS NOT NULL AND "state" <> 'Resolved';

CREATE UNIQUE INDEX "InboxItem_open_source_unique"
  ON "InboxItem"("orgId","sourceType","sourceId")
  WHERE "state" <> 'Resolved';
```

* `sourceAgent` is an index **column**, not a predicate literal, so a future
  agent gets its own key namespace with no migration.
* `orgId` leads both keys and must never be dropped: a unique index is enforced
  **below** the RLS floor, so a tenant-less key leaks existence across tenants.
* The source rule is **partial**, not the full `@@unique([orgId, sourceType,
  sourceId])` that `NeedsAttentionItem` carries. That full unique is safe there
  only because `sourceId` is an `AgentAction` id. Here `sourceId` is often a
  **domain** id, and a full unique would mean an invoice that once produced a
  resolved item could never produce another card (DEFECT_LOG C-1).
* Producers treat a P2002 on either index as "already carded" and skip,
  savepoint-wrapped so the surrounding transaction survives (`proposeCards`
  pattern, ported verbatim).

---

## 4. Exposure (owner ruling D6) — frozen

* **Definition.** `exposureCents` = **open balance** = `grossRate − paidAmountCents`,
  computed through `src/lib/money.ts` in integer cents. Never a float, never a
  re-implemented formula.
* **A dunning draft is priced by ITS invoice**, never by the customer's whole AR
  balance — otherwise one customer dominates the top of the list and the queue
  stops being a work order.
* **`exposureCents` is NULLABLE, and `NULL` means "no exposure is derivable".**
  It is a **finding to surface**, never `0` (DEFECT_LOG C-5). Writing `0` for
  unknown ranks the unknown as harmless, and 71 of today's 87 items would be
  affected.
* **`exposureBand`** (0 = priced, 1 = unpriced) is a materialised sort band so the
  composite index carries the whole sort key and `ORDER BY … DESC` cannot put
  NULLs first (C-1). The read path surfaces the unpriced band **with its own
  count** — "N items we could not price" is a truthful envelope; hiding them is
  not.
* **`exposureBasis`** (`invoice | evidence | sum | estimate | none`) is stored per
  item so a later change to what exposure *means* is auditable rather than
  retroactive. Changing the definition silently re-ranks the owner's morning and
  re-prices past decisions; that is why it is frozen here.
* Repricing writes `exposure*` **and nothing else** — never `version`, never
  `sourceFingerprint` (§1.3).
* Before the money-ranked list is trusted, exposure is crossfooted against an
  independently computed SQL sum over `Financials` / `PaymentEvidence`.

---

## 5. The executor: two lanes

`InboxCommand.effectLocality` is `"local" | "remote"` and is recorded **on the
row**, never inferred from the action key at read time — a later catalog edit
must not be able to retroactively re-describe how a past decision committed.

The registry **refuses to load** any action that is `mutatesMoney &&
effectLocality === "remote"` unless it declares a compensating action: a remote
irreversible money effect is a shape this repo has no safe pattern for.

### 5.1 Local lane — all local money, and every non-money action

```
advisory lock
  → item CAS on (version, sourceFingerprint)
  → live membership re-read (the LIVE role, not the request's stale claim)
  → precondition() re-derive
  → effect()                       ← the money write
  → InboxCommand create/replay
  → critical audit
  → ONE COMMIT
observe()  ← a SEPARATE, LATER transaction; then the item settles
```

This is the repo's own outstanding TODO, in its own words
(`src/lib/needs-attention/execute-command.ts:36-46`): "a local money effect
commits inside `handler.decide`'s own transaction, so a failure of TX B
(including its critical audit) can no longer roll that money back… this
orchestrator needs a local-transactional variant that runs dispatch inside TX A."

`observe()` must run **after** the commit: reading your own uncommitted write
proves nothing. A crash before `observe()` leaves a committed effect **with** a
committed command row — recoverable, and never a lost or doubled dollar.

### 5.2 Remote lane — dunning send ONLY

The existing claim / stamp / send / verify / settle sandwich, ported **verbatim**:

* **Claim / lease renew** — `updateMany` pinned on the sending state **and an
  exact `sendLeaseExpiresAt` equality match**, returning the new lease only when
  `count === 1` (`src/lib/ar-agent/send-dispatch.ts:188-199`, `:239-249`).
* **The lease match is exact equality, never `gte`.** A `gte` lets two senders
  both believe they hold the lease (`send-dispatch.ts:162`).
* **The standalone dispatch stamp is its own single-statement transaction** and
  `stamped !== 1 ⇒ stop` (`execute-command.ts:266-296` — the measured
  one-click-two-effects bug). Anywhere a `count` is discarded, that bug returns.
* **`FinalizeLostRace` keeps rolling back the `DunningEvent` creates** in the same
  transaction (`src/lib/ar-agent/finalize.ts:196-205`). Events without a
  corresponding status flip are fabricated send history.
* **Reconcile writes NOTHING to a row whose lease has not expired.** A live lease
  means a sender process still owns the row (`prisma/schema.prisma:2542-2547`).
  This is the anti-fabrication rule and it is why the lease exists.

You cannot put an irreversible SMTP call inside a database transaction, which is
the entire justification for this lane — and the reason it is scoped to exactly
one action.

### 5.3 Bulk (owner ruling D5)

`withOrg`'s transaction ceiling is **15 s timeout / 5 s maxWait**, measured at
`src/lib/with-org.ts:73-75`. A 47-row bulk approve in one transaction blows it.

Therefore: **bulk is N independent single-item local transactions under one batch
receipt.**

* per-batch **cap**, defaulting low, configured in `AppConfig`;
* a **typed total-dollars confirmation** (type the number, not click "OK");
* every member re-runs its own `precondition()` re-derive, so a drifted row is
  **skipped**, not booked;
* **partial success is a first-class outcome**, reported per item — the batch
  receipt records which members committed and which did not.

---

## 6. Observe-before-resolve (owner ruling D4)

> **An item resolves only from observed domain state. There is no code path from
> "the handler returned" to "the item is resolved".**

`observe()` re-reads the **domain row** — `Financials`, `Load`, `DunningEvent` —
in a transaction *after* the effect committed, and the executor writes the item's
state from that observation. `outcomeVerifiedAt` is set from the observation, not
from the dispatch.

Consequences:

* A handler that succeeds but whose domain read does not confirm the change
  leaves the item **`Unverified`**, visible, and un-resolved. An honest unknown
  outranks a comfortable lie.
* The deciders that today write `agentAction.updateMany({status})` across 22 call
  sites stop writing item state entirely; they become `effect()` bodies. **The
  executor is the only writer of `state`.**

---

## 7. Auto-resolve asymmetry (owner ruling D3)

The closure verifier may close a card the owner never touched **only on positive
observation** — the money demonstrably already moved.

* **Positive observation may close.** Absence of evidence may not. "I could not
  find the payment" is not "there was no payment".
* Every auto-resolve writes a **critical audit** row and is **unconditionally
  reopenable**.
* **The first run is REPORT-ONLY** and must identify the known stale cards before
  the verifier is ever allowed to write. A systematic auto-resolve bug closing
  hundreds of cards in one night is recoverable only from audit rows, which is
  why the report-only run is a gate and not a courtesy.
* Reopen is not a failure state: `reopenedCount` and `driftReason` exist so a
  contradiction is recorded rather than argued about.

---

## 8. Signals, schedules, and alarms

* `InboxSignal` writes **dense zero buckets**: one row per `(stream, hour)`
  **including `observedCount = 0`**. You cannot index the absence of rows; you can
  index the presence of a zero. The 2026-08-11 intake outage was invisible
  precisely because "nothing arrived" wrote nothing.
* `observedAmountCents` is **nullable**; `NULL` means "no amount is meaningful
  here" and is never `0` (C-5). `zeroYieldCount` / `scannedCandidates` carry the
  unparsed-format signal: scanning many candidates and yielding none is a parser
  outage wearing a quiet day's clothes (C-16, C-26). **R3 addition:**
  `zeroYieldCount` is wired for the `gmail_ingest` stream only
  (`GmailReconIngestion.status = 'Skipped'` in the bucket — a message scanned
  and classified as noise, yielding no evidence); it is a reserved, honestly
  hardcoded `0` for `evidence_extract`/`agent_run.<agent>`/`command_write`,
  none of which carry an analogous "scanned, rejected" state on their source
  table today. `scannedCandidates` diverges from `observedCount` only for
  `agent_run.<agent>` (the RLS-zero-rows discriminator — see `signals.ts`).
* `InboxBaseline` can hold trailing **14-day, same-weekday** medians, but a
  Drought/Degradation alarm is legal only when that stream also has an explicit
  volume expectation. **No current stream has a ratified hourly volume SLA.**
  Current zero buckets remain useful observations; the production watcher does
  not turn normal quiet hours into outages. Existing alarms from that retired
  premise resolve as `alarm_policy_retired`, never `pipeline_recovered`.
* Tick-driven liveness is measured from `GraphSchedule` plus the exact
  `AgentRun` row named by `lastRunId`. Missing/overdue schedules, absent receipts,
  failed/partial runs, and stale Running receipts alarm; a disabled tenant
  automation does not.
* Missing required runtime capabilities are `unconfigured` Pipeline cards. The
  card records only bounded setting names and booleans—never credential values.
* A valid pipeline alarm is itself an inbox item in tier **`Pipeline`**, which
  outranks every dollar figure: when a declared pipeline is broken, the dollar
  figures below it cannot be trusted.
* `AgentRun` is **not** renamed or recreated by this program, because health is
  measured from those rows and a rename restarts that clock at zero.

---

## 9. Owner rulings ledger

Provenance: **[SYN]** = `20260818-agent-inbox-langgraph-rebuild-synthesis.txt`
(2026-08-18), **[PLAN]** = `20260818-agent-inbox-FULL-REMOVAL-revised-plan.md`
(2026-08-18), **[R2]** = the R2 delegation brief (2026-08-18). Entries marked
**OPEN** are recommendations of record that the owner has not yet ruled on; they
are listed so a later reader cannot mistake a recommendation for a decision.

| # | Question | Ruling | Date / source |
|---|---|---|---|
| **D1** | Which scheduler owns production cadence? | **RESOLVED 2026-09-01.** cron-job.org is the sole scheduler, authenticated only by `Authorization: Bearer CRON_JOB_KEY`; the repository registers no Vercel Cron. | [MEASURED] 2026-09-01 |
| **D2** | Product LLM provider for document and Inbox intelligence | **OpenRouter with pinned `google/gemini-3-flash-preview`.** Document extraction, payment adjudication, collections reply classification, and the `enrich@v1` judgment graph use OpenRouter. The judgment graph sends only state, priority tier, exposure cents, age/due timing, categorical match signals, and candidate action ids—no names, emails, documents, references, database ids, raw producer prose, or secondary money fields. The local `bedrock-orchestrator` AWS profile is development tooling only and is never a product runtime credential. | Owner approval 2026-08-19 |
| **D3** | May the system close a card the owner never touched? | **YES — positive observation only**, with critical audit and unconditional reopen, and the **first run is report-only**. See §7. | [SYN] 2026-08-18, carried [R2] |
| **D4** | Does a human mutate money from inside the queue? | **YES**, through a deterministic service, on human approval, inside one transaction, with a receipt. The doctrine preserved is "**no runtime LLM mutates money**" — not "verify never mutates", which is what produced 71 unpriced archive-only cards. Enforced by §6's observe-before-resolve. | [SYN] 2026-08-18, carried [R2] |
| **D5** | Bulk approve, and its ceiling | **Capped, defaulting low, typed total-dollars confirmation, per-item precondition re-derive, N independent transactions under one batch receipt.** See §5.3. | [SYN] 2026-08-18, carried [R2] |
| **D6** | Exposure definition | **Open balance (`grossRate − paidAmountCents`) via `money.ts`; a dunning draft is priced by ITS invoice, not the customer AR; `NULL` ≠ 0.** Frozen in §4. Effectively one-way: once the owner's morning is organised by this number, changing its meaning re-ranks the queue and re-prices past decisions. | [SYN] 2026-08-18, frozen here |
| **D7** | May a graph-originated proposal enter the AR auto-execute lane? | **NO, in v1, no exceptions.** An LLM-shaped proposal auto-executing on day one spends trust that has not been earned. | [SYN] 2026-08-18 |
| **D8** | Is money-decision history ever dropped? | **Never.** It is the audit trail for every dollar moved by a click; the cost of keeping it is a line in a schema file. The only truly irreversible schema decision in the program. | [SYN] 2026-08-18 |
| **D9** | Archive or migrate legacy money-decision history? | **ARCHIVE BY RENAME** (`AttentionCommand`/`NeedsAttentionItem`/`AgentAction` → `*Archive`), plus a read-only legacy lookup on item detail. Never a backfill: a backfill has to rewrite `requestId`/`resultCode` to fit the new unique key — i.e. edit the idempotency keys of past money decisions. Rename preserves rows, FK and policies with zero transformation and reverses in seconds. | [PLAN] §7 / [R2] 2026-08-18 |
| **D10** | What URL does the new surface live at? | **`/inbox`, with `/agents` a permanent 308.** A redirect is a bookmark catch, not a legacy escape hatch — it renders the new surface, so it cannot become a hiding place. The `?legacy=1` branch and both fail-safe legacy renders are deleted. | [PLAN] §7 / [R2] 2026-08-18 |
| **D10a** | Supersede — where does the surface live now? | **SUPERSEDES D10, 2026-09-10 owner ruling.** The decision queue moved to `/decisions` (`/decisions/evidence`); `/inbox` is now driver↔dispatch messages (the same word as the mobile Inbox tab). `/agents`, `/agents/:path*`, and `/inbox/evidence` are permanent bookmark catches to `/decisions` / `/decisions/evidence`; bare `/inbox` is deliberately **NOT** a redirect — a sibling slice serves the real surface there. | gstack decision `1d440b5c` supersedes `9a044f71`; 2026-09-10 |
| **D11** | How long is the shadow window? | **NO SHADOW TRIAL.** The plan's 10-business-day shadow parity is *not* run. The mandatory hard gate is instead the **flip-day re-derive diff**: on flip day the new intake re-derives from live domain state and the diff of open cards against the legacy queue must be explained item by item before the delete lands. *(This ruling overrides [PLAN] C3/D11, which recommended a 10-day shadow.)* | **[R2] 2026-08-18** |
| **D12** | What happens to items open in the legacy queue at the flip? | **REBUILD FRESH — do not migrate them.** The new intake re-derives from live domain state; any card that does not reappear is a **finding to investigate**, not data loss (the money is still in `Financials`). Migrating them would import exactly the stale, already-settled cards the closure verifier exists to kill. | [PLAN] §7 / [R2] 2026-08-18 |
| **D13** | Does the archive stay tenant-isolated? | **YES, unconditionally.** The rename carries the RLS policies, and the archive names go into the guard's expected-tables assertion. An archive read path that drops RLS is a cross-tenant read of every money decision ever made; "it's just history" is not a mitigation. | [PLAN] §7 / [R2] 2026-08-18 |

D11 is the ruling that most changes the risk profile: without a shadow window,
the flip-day diff is the **only** chance to catch a `dedupeKey` formula bug that
silently merges or splits cards. It is therefore a **hard gate** — an unexplained
entry in that diff blocks the delete.

---

## 10. Tenancy

Every spine table carries `orgId`, `FORCE ROW LEVEL SECURITY` and a
`tenant_isolation` policy, copied from
`20260804120000_needs_attention_phase1/migration.sql:200-216` (no `GRANT` — the
shadow database has no `rls_app` role).

The checkpoint pair matters most: a vendor-shaped checkpoint table **without** an
`orgId` column would be invisible to the `orgId`-driven half of
`rls-coverage.test.ts`, which selects governed tables by column presence. That
hole is why R1 added the "un-tenanted tables must be explicitly allowlisted"
assertion, and why the checkpoint tables here are tenant-columned like any other.

Isolation is proven **behaviourally, on a `NOBYPASSRLS` role**. A superuser
bypasses RLS unconditionally and `FORCE` only subjects the table owner, so an
isolation probe run as owner proves nothing — it would pass on a table with no
policy at all.

---

## 11. What R2 does NOT do

* No route, no cron, no producer, no reader touches these tables.
* No LangGraph dependency is installed; `graphKey` / `graphVersion` / `threadId`
  / the checkpoint pair are inert columns and tables.
* No legacy table is renamed, revoked, or dropped.
* Rollback for R2 is `DROP TABLE` on seven tables plus four nullable `AgentRun`
  columns. Nothing depends on them.

---

## 12. Graph runs (R9) — the two obligations the saver cannot enforce

R9 installs LangGraph **quarantined** (nothing imports `src/lib/graph`) and lands
`PrismaCheckpointSaver` over the checkpoint pair. Two rules bind every caller
R10 adds, because neither can be enforced from inside the saver:

* **Every graph invocation runs at `durability: "sync"`, through
  `invokeGraphDurably` (`src/lib/graph/invoke.ts`).** LangGraph's default is
  `"async"` (measured: `pregel/index.js:891`), under which the loop advances past
  a superstep whose checkpoint write is still in flight and awaits the
  outstanding writes only in `invoke`'s `finally` — so a process killed mid-run
  loses them. The visible damage is the owner's suspended `interrupt()` missing
  on restart, which is exactly what R9's I-0 proof exists to rule out.
* **`configurable.orgId` MUST come from the authenticated session**, never from a
  request body, query parameter or job payload. The saver's thread-id tripwire
  proves only that the thread id and the config name the SAME org; a caller who
  supplies both halves for a victim org passes it, and `withOrg` will then set
  the GUC to that org honestly. RLS is a wall between tenants, not a check on who
  you claim to be — the wall here is the caller's honesty (DEFECT_LOG C-6).

And the rule R9 does not change: **a checkpoint is not a receipt.** §0 still
governs. R9's own measurement is the proof — on resume a node re-runs *from its
top*, so everything before an `interrupt()` happens twice; `InboxCommand` remains
the only row that can say whether an effect happened.

---

## 13. The five graphs, and where each one's org comes from

| Graph | Thread scope key | Nodes | Interrupts? |
|---|---|---|---|
| `sweep@v1` | `{recon-sweep\|verify-sweep}:{UTC day}` | `bind` → `run` | no |
| `intake@v1` | `mailbox:{UTC day}` | `bind` → `run` | no |
| `watch@v1` | `watch:{UTC day}` | `close` → `alarm` | no |
| `decide@v1` | `item:{InboxItem.id}` | `propose` → `gate` → `follow_up` | **yes, at `gate`** |
| `enrich@v1` | `item:{InboxItem.id}` | `derive_context` → `judge` → `persist` | no |

§12's second obligation — **`configurable.orgId` MUST come from the
authenticated session, never from a payload** — is discharged per invoke site,
and every site can name what it read:

| Invoke site | Where `orgId` comes from |
|---|---|
| `tick-runners.ts` → `sweep@v1` (recon, verify) | The tick's own enumerated tenant. `tick.ts` walks `selectOrgPage`'s keyset over `Organization` and claims a `GraphSchedule` row under `withOrg(orgId, …)` before the runner is called. `/api/cron/tick` accepts **no** org parameter — there is no body to launder one in from, only the cron-job.org `CRON_JOB_KEY` bearer credential. |
| `tick-runners.ts` → `intake@v1` (gmail) | Same enumeration, **narrowed further**: the runner refuses unless that org is the one `resolveGmailOrgId()` resolves as the single app-password mailbox owner. |
| `pipeline-alarms.ts` tick hook → `watch@v1` | Same enumeration, passed through `InboxTickHookContext.orgId`. |
| `intelligence-hook.ts` tick hook → `enrich@v1` | Same tick enumeration. Target ids come from that org's RLS-scoped ranked Inbox read; the invoke accepts no request payload. |
| `executor-local.ts` → `decide@v1` (resume) | `input.orgId`, which `executeInboxAction` asserts equals `input.actor.orgId` before anything runs — the org the caller's credential resolved to (C-6). |
| `drain.ts` tick hook | Same tick enumeration; every statement runs inside `withOrg` on that org. |

Two R10 rules that bind everything built on top of these:

* **Effect-first resume.** For `decide@v1` the executor runs FIRST and the graph
  is told afterwards, outside every transaction, in a `try/catch` that reports
  and swallows. An item with no thread — or with a thread nobody can resume — is
  **fully decidable**, and that is proven by killing a run mid-`interrupt()` and
  driving the item to a money-verified resolution with the resume guaranteed to
  fail (`decide-kill.db.test.ts`).
* **`watch@v1` splits one transaction into two, and the direct call stays.** A
  `withOrg` transaction may not span a graph invocation, so `close` and `alarm`
  commit separately. `runInboxSignalWatch` is unchanged and still runs
  atomically from `/api/cron/inbox-signals`; `src/lib/graph/graphs/watch.ts`
  states the exact cost of the split and the four things that bound it.
* **`enrich@v1` is advisory and CAS-bound.** It cannot change rank, exposure,
  state, allowed actions, or execute a side effect. It persists sanitized summary,
  urgency, confidence, and at most one action id from the server-generated
  candidate set only when version, source fingerprint, and proposal hash still
  match the facts it judged. Provider failure leaves the deterministic card intact.
