# Phase 5 Arming Runbook — Needs Attention

Operator runbook for arming the Needs-Attention canary on prod (Neon JKX, Vercel).
Written against final merged main `6704fd0`. Follow in order; do not skip steps.
Plan authority: `docs/NEEDS_ATTENTION_AGENT_IMPLEMENTATION_PLAN.md` §§ Phase 5 (line 1325) and 21 (rollback, line 1658).

Flag facts that govern everything below (all verified, `src/lib/needs-attention/flags.ts`):

- Parsing is exact-match `=== "true"` — `1`, `yes`, `TRUE`, trailing space/newline all read OFF (flags.ts:127-129).
- Precedence chain: `NEEDS_ATTENTION_PROJECTION_WRITE` → `NEEDS_ATTENTION_READ` → `NEEDS_ATTENTION_DECISIONS`. A downstream flag can never enable without its parent. `MCP_ENABLED` is independent and kills MCP regardless of queue flags.
- **An EMPTY or unset `NEEDS_ATTENTION_ORG_ALLOWLIST` allows EVERY org** (flags.ts:196-203). Set the allowlist BEFORE or in the same dashboard save as `NEEDS_ATTENTION_READ=true`, never after.
- Env reads are call-time, but on Vercel an env change only reaches functions via a **redeploy**. Every dashboard flag change below = save env → redeploy → verify live behavior. Set env via the **dashboard**, not `vercel env` CLI (unreliable on this machine).

---

## 1. Arming sequence

### Step 1 — Prod backfill (local machine, three-agent `--write` loop)

Run from a checkout of merged main (the 2C-generalized CLI). Get the prod connection string via neonctl (`--database-name` and `--role-name` are mandatory or it returns empty):

```sh
export DATABASE_URL="$(neonctl connection-string br-cold-breeze-aixekvvt \
  --project-id winter-thunder-86883063 \
  --database-name neondb --role-name neondb_owner)"
# sanity: psql "$DATABASE_URL" -c 'select current_database();'  → neondb
```

Open rows first, all three agents (`NEEDS_ATTENTION_PROJECTION_WRITE=true` is required **in-process** by the CLI; it turns nothing on in any deployed environment):

```sh
for AGENT in money-verify ar-collections reconciliation; do
  NEEDS_ATTENTION_PROJECTION_WRITE=true \
  npx tsx --tsconfig scripts/tsconfig.na.json scripts/na-backfill-verify.ts \
    --write --agent=$AGENT
done
```

Then terminal history — **only** for `money-verify` and `reconciliation` (`--terminal` on `ar-collections` is refused by design, `TERMINAL_BACKFILL_UNSUPPORTED_AGENTS`, backfill.ts:82):

```sh
for AGENT in money-verify reconciliation; do
  NEEDS_ATTENTION_PROJECTION_WRITE=true \
  npx tsx --tsconfig scripts/tsconfig.na.json scripts/na-backfill-verify.ts \
    --write --terminal --agent=$AGENT
done
```

Each run must exit `0` (exit code is per-org strict: any org failure exits non-zero). A non-zero exit = stop, read the per-org failure line, fix, re-run (backfill is idempotent and safe to re-run).

### Step 2 — Parity proof (`--repair`, dry run)

```sh
for AGENT in money-verify ar-collections reconciliation; do
  npx tsx --tsconfig scripts/tsconfig.na.json scripts/na-backfill-verify.ts \
    --repair --agent=$AGENT
done
```

PASS = every org line shows `missing=0 staleState=0 staleFingerprint=0 staleDerived=0 orphan=0`. `d2BlockedUnknown` and `terminalUnsupported` are *reported, never repaired* — nonzero there is allowed but must be explained (the CLI prints the ids). Any other nonzero category = do NOT proceed; investigate.

Cross-tenant check (must return 0 rows):

```sh
psql "$DATABASE_URL" -c '
SELECT i.id, i."orgId" AS item_org, a."orgId" AS source_org
FROM "NeedsAttentionItem" i
JOIN "AgentAction" a ON a.id = i."sourceId"
WHERE i."sourceType" = '"'"'AgentAction'"'"' AND a."orgId" <> i."orgId";'
```

(You are querying as `neondb_owner`, `rolbypassrls=true`, so absent means absent.)

### Step 3 — Vercel dashboard: `NEEDS_ATTENTION_PROJECTION_WRITE=true` (Production)

Dual-writes go live; reads stay off (`/agents` still renders `LegacyAgentInbox`, every `/api/needs-attention/*` route 404s). Save → redeploy → verify:

- `curl -s -o /dev/null -w '%{http_code}' https://<prod>/api/needs-attention/health` → `404` (correct — read is still off).
- After the next specialist cron pass, confirm shadow writes landed: `SELECT "sourceAgent", count(*) FROM "NeedsAttentionItem" GROUP BY 1;` and `SELECT agent, status, count(*) FROM "AgentRun" WHERE "startedAt" > now() - interval '1 day' GROUP BY 1,2;`

### Step 4 — Observe ONE WEEK of shadow operation

Daily during this week (health API is still 404 — SQL and the CLI are your only instruments):

- `--repair` dry run for all three agents (Step 2 loop): drift categories stay 0.
- AgentRun SQL above: all three agents (`money-verify`, `ar-collections`, `reconciliation`) show `Succeeded` rows at their expected cadence; no `Failed` streaks; no agent silent.
- Cross-tenant SQL: still 0 rows.
- Vercel runtime logs: no `observe-summary` anomaly lines (`blockedWrites`, `handlerMisses`, `missingOnRetire`) and no new Sentry events tagged from `src/lib/observe.ts`.

Any unexplained drift or anomaly: fix first, restart the week.

### Step 5 — Vercel dashboard: canary READ on

In ONE save, set BOTH (allowlist first is meaningless if saved separately then partially deployed — one save, one redeploy):

```
NEEDS_ATTENTION_ORG_ALLOWLIST=<canary Organization.id>
NEEDS_ATTENTION_READ=true
```

Comma-separated `Organization.id` values; find the canary org id with `psql "$DATABASE_URL" -c 'SELECT id, name FROM "Organization";'`.

Redeploy, then verify:

- Canary org session: `/agents` renders the unified queue; `GET /api/needs-attention/count` returns a number; health strip populates from real AgentRun rows.
- ANY other org session: `/agents` still renders the legacy inbox; `/api/needs-attention/*` → 404.

### Step 6 — DECISIONS STAY OFF

`NEEDS_ATTENTION_DECISIONS` remains unset/false until every item in §5 below clears. Specialist deep links remain the action path. Every handler additionally still sets `decideNotYetEnabled: true`, and `decision-claim.ts:294` refuses before a command row can be minted — the flag is the second lock, not the only one.

---

## 2. The two-week clock

**Starts:** the moment Step 5 is live (`NEEDS_ATTENTION_READ=true` for the canary org, verified in the browser). The Step 4 shadow week does not count toward it.

**"Stable" means, measurably (plan line 1332):**

1. **Zero unexplained drift** — the Step 2 `--repair` dry-run loop, run at least weekly (daily preferred), shows 0 in `missing/staleState/staleFingerprint/staleDerived/orphan` for all three agents across all orgs. `d2BlockedUnknown`/`terminalUnsupported` populations must be enumerated and explained, not growing silently.
2. **Zero cross-tenant rows** — the §1 Step 2 SQL returns 0 rows, every check.
3. **No safety-invariant violation** — no duplicate send, no wrong load/invoice/amount/org, no success-without-verified-outcome, no unaudited money write (plan §Phase 4 gate list). Any one = clock reset + DEFECT_LOG entry.
4. **Health strip green from real AgentRun rows** — `GET /api/needs-attention/health` (as canary org) shows all three agents `Healthy` or legitimately `Running`; no `NeverRun`/`Unavailable`/`Error`, and `Delayed` only with a documented cause. Note the 48h/1h thresholds are self-described unratified placeholders — treat `Delayed` as under-reporting urgency.

**Resets the clock (back to day 0):**

- Any unexplained parity drift or cross-tenant row.
- Any safety-invariant violation.
- Any critical defect confirmed in the queue surface (fix it, log it in `docs/DEFECT_LOG.md` with a prevention, restart).
- Turning READ off for the canary (rollback) — re-arming restarts the clock.
- A deploy that changes needs-attention read/projection code restarts nothing by itself, but the post-deploy self-smoke (real user journey, plan line 1337) is mandatory; a failed smoke = defect = reset.

---

## 3. Monitoring routine

Instruments (from ops verification): AgentRun telemetry (`agent-run.ts`, written at all three specialist boundaries), `health.ts` via `GET /api/needs-attention/health` + `healthExceptions` in the list envelope, the `--repair` parity CLI, and `observe-summary` counters → Vercel log drain / Sentry. There is NO scheduled parity check and NO latency/overturn surface (see §6) — the routine below is the compensation.

**Daily (5 min):**

1. Open `/agents` as the canary org — health strip green, queue renders, no stale-data banner.
2. `GET /api/needs-attention/health` (canary session) — every agent `Healthy`/`Running`; investigate any `Error`/`Unavailable`/`Delayed`/`NeverRun`.
3. Vercel runtime logs (prod project) — grep for `observe-summary` anomaly lines (`blockedWrites`, `handlerMisses`, `missingOnRetire`) and any needs-attention 5xx. Check Sentry for new events.
4. Confirm the day's crons actually ran: AR (`/api/cron/billing`, vercel.json `0 8 * * *`) and the externally scheduled ones — verify-agent, recon-agent, gmail-evidence run from cron-job.org, NOT vercel.json. `SELECT agent, max("startedAt") FROM "AgentRun" GROUP BY 1;` — a missing external cron shows up ONLY here. **`attention-reconcile` is in that query too** (the sweep brackets each org with `AgentRun`), and it is the one agent whose expected cadence is sub-hourly: `SELECT count(*) FROM "AgentRun" WHERE agent = 'attention-reconcile' AND "startedAt" > now() - interval '1 hour';` must be > 1, or only the daily Vercel floor is firing and the external trigger is dead.

**Weekly (30 min):**

1. Full parity sweep: §1 Step 2 `--repair` loop, all three agents, all orgs. Record the output lines.
2. Cross-tenant SQL check (§1 Step 2). Must be 0.
3. Latency spot-check (ad-hoc SQL — no built surface): `SELECT agent, percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM ("finishedAt"-"startedAt"))) FROM "AgentRun" WHERE "finishedAt" IS NOT NULL AND "startedAt" > now()-interval '7 days' GROUP BY 1;`
4. Unknown/Blocked census (no dedicated counter exists): `SELECT state, "executionState", count(*) FROM "NeedsAttentionItem" GROUP BY 1,2;` and `SELECT status, count(*) FROM "AttentionCommand" GROUP BY 1;` — with the reconcile cron wired (§5 item 2), a `Processing` row older than 10 minutes or an `Unknown` row surviving two sweep intervals means the sweep is not running or its handler cannot verify; both are incidents.
5. Note recon-shadow blind spot: `runReconShadow` writes no AgentRun rows — if the shadow poller dies, health cannot see it. Check its cron-job.org execution history directly.

---

## 4. Rollback card

Per-flag off-switches, in the MANDATORY order of plan §21. Each is a dashboard env change + redeploy. All degradations below are verified against merged code.

**1. `NEEDS_ATTENTION_DECISIONS=false` (or delete)** — first, always.
Degrades to: read-only queue. Decision/command routes 404 before any write (`[id]/decision/route.ts:70-75`, `commands/[id]/route.ts:47-52`). A mid-flight `Processing` command is NOT stranded or corrupted — the decider (`execute-command.ts`) and reconciler import no flags and settle it normally. AR `Sending` rows terminalize from the GmailSendAttempt ledger on every AR pass, flag-independent. **Known loss:** the command-poll route 404s too, so a client watching a 202-accepted command loses visibility; the outcome is observable only via DB (`SELECT status, "outcomeCode" FROM "AttentionCommand" WHERE id='...';`).

**2. Reconcile every in-flight effect** — fire the reconcile cron directly and wait for it to return:

```sh
curl -s -H "Authorization: Bearer $CRON_SECRET" \
  https://<prod>/api/cron/attention-reconcile
```

It answers with the sweep envelope (`orgs`, `orgErrors`, `orgsSkippedForDeadline`, `wrapped`, `totals`, per-org `results`). **The sweep is complete only when `orgErrors === 0` AND `orgsSkippedForDeadline === 0` AND `wrapped === true` — re-run until all three hold** (a clean run that did not wrap processed a full page but not the whole table; the org cursor resumes at the tail it stopped on, so re-running is safe and makes forward progress). The route is deliberately NOT gated on `NEEDS_ATTENTION_DECISIONS`, so it still works after step 1. Never convert an ambiguous external effect to success to finish rollback. Verify by the AttentionCommand census SQL: zero `Processing` older than 10 min, `Unknown` only with an open investigation.

**3. `NEEDS_ATTENTION_READ=false`** — restores the legacy surface.
Degrades to: all five read routes 404 on the very next request (`api-guard.ts:60-66`, re-read per request). An open queue page keeps cached data with an inline "Showing the last data that loaded" warning (`needs-attention-queue.tsx:223-228`); the nav badge maps 404 → legacy count fallback (`use-nav-badges.ts:104-115`); a reload server-renders `LegacyAgentInbox` (`agents/page.tsx:91-94`). Shadow projection writes CONTINUE (verified: projectionWrite is independent of read).

**Narrower alternative to 3:** remove the org from `NEEDS_ATTENTION_ORG_ALLOWLIST` — same read+decisions suppression for that org only, projection untouched. The global kill switch always overrides an allowlist `true`; an allowlist entry can never resurrect a globally-off capability.

**4. `NEEDS_ATTENTION_PROJECTION_WRITE=false`** — only after all source paths are verified functional.
Degrades to: every dual-write site skips inertly inside the shared transaction (`project.ts:119-120, 330-331, 455-456` return `emptySummary(skipped:true)`); the specialist's domain write in the same tx commits unaffected. Re-enabling later requires §1 Steps 1-2 (backfill + parity proof) before Step 3.

**5. `MCP_ENABLED=false`** — independent; kills the MCP transport with a bare 404 (`[transport]/route.ts:143-145`) regardless of queue flags, and does NOT suppress the web chain.

**Never:** delete projection rows in anger (structurally safe anyway — the only outbound FK is to Organization; `AttentionCommand→item` is ON DELETE RESTRICT; no code path deletes the three tables), and never run a destructive down migration (none exists; the phase-1 migration is purely additive).

---

## 5. Open items blocking 4A decisions

`NEEDS_ATTENTION_DECISIONS` stays off until ALL of these clear:

1. ~~**Real-Postgres command test.**~~ **DONE.** `src/lib/needs-attention/execute-command.db.test.ts` drives the real `executeAttentionDecision` and the real `reconcileStuckCommands` against real Postgres: claim → dispatch stamp → verified settle, idempotency replay over a real unique violation, the second-decision 409, two CONCURRENT decisions → one effect, cross-org refusal, and both reconciliation branches. Runs when `DATABASE_URL` is set (local recipe: port 5433, db `na_clean`; measured green as both the owner role and `rls_probe:probe`), run-scoped ids, nothing deleted (P6 money triggers block teardown).
2. ~~**Reconcile cron wiring.**~~ **CODE DONE — ONE OPERATOR STEP REMAINS.** `GET /api/cron/attention-reconcile` (CRON_SECRET auth) now drives `reconcileStuckCommands` across every org, and `vercel.json` declares the daily floor `0 7 * * *`. **Before flipping `NEEDS_ATTENTION_DECISIONS`:**
   - Register the route in **cron-job.org** at **every 15-30 minutes** with the `Authorization: Bearer $CRON_SECRET` header. Daily is only a floor — `ATTENTION_COMMAND_STUCK_MS` is 10 minutes, and a daily-only reconciler means a crashed decision holds its item claimed for up to a day. Sub-daily cannot be declared in `vercel.json` (DEFECT_LOG D-#9: Hobby rejects sub-daily crons *at deploy time*), which is why this is an external trigger like verify-agent/recon-agent/gmail-evidence.
   - **Verify by observation, not by configuration:** the sweep writes an `AgentRun` row per org under agent `attention-reconcile`, so `SELECT agent, max("startedAt"), count(*) FROM "AgentRun" WHERE "startedAt" > now() - interval '1 hour' GROUP BY 1;` must show **≥ 2** reconcile runs in the last hour (use the 15-minute cadence to keep this check unambiguous — at exactly 30 minutes the 1-hour window is boundary-sensitive). One-per-day means only the Vercel floor is firing and the external trigger is dead. A non-daily `attention-reconcile` Sentry check-in is the same signal from the other side.
   - Then rehearse the §4 in-flight rollback order in production (the Phase 5 gate requires it tested).
3. ~~**`registry.ts` split.**~~ **DONE.** The §8 contract moved to `src/lib/needs-attention/handler-contract.ts` (re-exported, zero importer churn); `registry.ts` is 418 LOC with no allowlist entry.
4. **Four open owner rulings** (each a one-line/one-site change; brief method: beware laundered RATIFYs):
   - **Reply-tier clock** — ratify or reject `businessDueAt` = receipt + 1 calendar day for `reply-*` items (SEC23_DECISION_BRIEF.md:62, NEW CHOICE, nothing shipped).
   - **`recon_mark_paid` tier** — ratify or reject: recon items carry no clock and land in Review, EXCEPT `recon_mark_paid` with a unique trusted candidate = Now on impact (SEC23_DECISION_BRIEF.md:63, NEW CHOICE).
   - **D4 version-bump confirm** — session ruled a human edit DOES bump `version` (reversing the brief's no-bump): admin B must 409 on a card admin A just rewrote. Confirm or reverse (projection brief).
   - **Ladder precedence confirm** — signed brief self-contradicts (taken literally, every ladder item is Now and L1-2 unreachable); session ruled the ladder mapping wins for dunning items (L3-4=Now, L1-2=Today). Single change site: `naPolicyV1TierForDunningItem`. Confirm or reverse.

Also standing from the handoff, pre-decisions: close the `full-auto` lever (`PUT /api/agent-config` accepts `autonomy:"full-auto"` with no server-side ceiling; `executeAction` re-checks only `enabled`) and land the reconcileSendingActions non-terminal-AttentionCommand skip (§6, rollback note 3) before 4D.

---

## 6. Findings from the three verification reports (verbatim)

Flag precedence report: **no findings** — all six precedence rules implemented, server-side enforced, and exhaustively tested (32-combination sweep).

### Blockers (ops readiness report)

**RESOLVED (reconcile caller).** The first blocker below is fixed in code: `GET /api/cron/attention-reconcile` + `vercel.json` `0 7 * * *` + per-org `AgentRun` telemetry. The quotes are left verbatim as the record of what the reports found; §5 item 2 carries the one operator step that remains (register the 15-30 min external trigger and OBSERVE it).

> **claim:** "reconcileStuckCommands has NO production caller — stuck Processing commands and Unknown outcomes are never swept in any deployed path"
> **evidence:** "grep for reconcileStuckCommands across src/ and scripts/ matches only its own module (src/lib/needs-attention/reconcile-command.ts:140) and the test fixture (attention-tx.fixture.ts:179). No cron route under src/app/api/cron/ imports it, no script invokes it, and it is not in vercel.json. The module itself promises §7's \"never remains indefinitely Processing\" via a bounded sweep (ATTENTION_COMMAND_STUCK_MS=10min, batch 50, Unknown→Reconciled only via handler.verifyOutcome), but until a cron/manual entry point exists, a process death mid-decision leaves the command Processing and the item claimed forever, and Unknown rows have literally no exit."

> **claim:** "Overturn/dismissal reasons are not captured anywhere durable — the Phase 5 'overturn reasons' monitor has no data source"
> **evidence:** "attentionDecisionRequestSchema (src/lib/needs-attention/schemas.ts:169) accepts an optional note (≤1000 chars), but the note is only folded into computeDecisionPayloadHash and passed transiently in AttentionDispatchInput (decision-effect.ts:44, decision-claim.ts:425); it is never persisted — model AttentionCommand (prisma/schema.prisma:2919-2949) has no note/reason column, buildResultJson excludes it, and no handler or audit-critical write stores it. There is no overturn-reason taxonomy, no dismissal-reason field, and nothing distinguishes 'human overturned the agent' from any other decision. Plan lines 237 and 1497 both name 'human overturn rate and reason' as required telemetry."

### Gaps (ops readiness report)

> **claim:** "No latency monitoring surface exists — raw timestamps are recorded but nothing computes or exposes run duration or decision latency"
> **evidence:** "AgentRun has startedAt/heartbeatAt/finishedAt and AttentionCommand has createdAt/dispatchedAt/completedAt/reconciledAt, so latency is derivable by ad-hoc SQL only. health.ts derives cadence (observedWindow = gap between last two successes) and staleness (Delayed >48h, heartbeat stall >1h), not duration; no code aggregates p50/p95 run time or click-to-settled decision latency, and no API/UI reports it."

> **claim:** "Queue-accuracy/drift monitoring is a manual, operator-run CLI with no schedule — parity defects surface only when someone remembers to run it"
> **evidence:** "The only accuracy/drift instrument is scripts/na-backfill-verify.ts --repair (logic in src/lib/needs-attention/backfill.ts repairOrg, backfill.ts:485), run as `npx tsx --tsconfig scripts/tsconfig.na.json scripts/na-backfill-verify.ts --repair [--agent=… --org=… --terminal]`. It is not wired to any cron route or vercel.json entry, covers one agent per invocation (NA_BACKFILL_AGENTS = verify, ar-collections, recon; backfill.ts:67), and refuses AR terminal rows (TERMINAL_BACKFILL_UNSUPPORTED_AGENTS, D2). Continuous drift signal exists only as observe-summary anomaly counters firing at write time — there is no scheduled whole-corpus parity check."

> **claim:** "Two of the three run-health signal sources (verify-agent, recon-agent crons) plus gmail-evidence have no schedule declared in the repo; health thresholds are unratified placeholders"
> **evidence:** "vercel.json declares only billing/retention/gmail-watch-renewal/sync-qbo. /api/cron/verify-agent, /api/cron/recon-agent, /api/cron/gmail-evidence and /api/cron/recon-shadow rely on an external scheduler (CRON_SECRET auth; operational memory: cron-job.org). health.ts's own header states the 48h Delayed floor and 1h heartbeat stall are 'conservative and explicitly NOT ratified' pending the Phase 0 per-agent SLA — so 'Delayed' under-reports urgency by design."

### Gap (rollback report)

**RESOLVED in code — see §4 step 2 for the command an operator now runs, and §5 item 2 for the external-trigger step that makes "in-flight rollback order tested in production" satisfiable.**

> **claim:** "reconcileStuckCommands — the mechanism rollback step 2 depends on to terminalize every stuck Processing/Unknown command — has no production caller: it is not wired into any cron route, vercel.json schedule, or opportunistic invocation, so an orphaned Processing command would remain Processing until the function is invoked manually, and the Phase 5 gate item 'in-flight rollback order tested in production' is not satisfiable as merged."
> **evidence:** "grep across src/ finds reconcileStuckCommands referenced only in its own file (src/lib/needs-attention/reconcile-command.ts:140) and the test fixture (src/lib/needs-attention/attention-tx.fixture.ts:179); src/app/api/cron/ contains no attention route (billing, gmail-evidence, gmail-watch-renewal, process-jobs, recon-agent, recon-shadow, retention, sync-qbo, verify-agent only); vercel.json crons list four paths, none attention-related. Mitigating: no Processing command can currently be minted in production — every handler sets decideNotYetEnabled: true (handlers/ar.ts:368,500; handlers/verify.ts:335; handlers/recon.ts:422,455,488) and decision-claim.ts:294 refuses BEFORE the command row is created — so the exposure begins at Phase 4A canary enablement, not today."

### Notes (both reports, abbreviated to claim only — full evidence in the source reports)

- recon-shadow cron writes no AgentRun rows, so shadow runs are invisible to the health API.
- Unknown-outcome visibility exists only as generic Blocked-state backlog; no counter isolates `executionState=Unknown` or command `status=Unknown`.
- Turning DECISIONS off mid-Processing removes operator visibility into the in-flight command (`commands/[id]` polls 404); terminalization itself is unaffected.
- AR's `reconcileSendingActions` lacks the Phase-4-gate-mandated skip of AgentActions whose AttentionCommand is non-terminal; race unreachable until 4D enablement, must land before it.
- Both the ops and rollback verifications ran against origin/main `6704fd0` via temporary worktrees because the named tree path was absent at their run time; this runbook was written in the restored `6704fd0` tree.
