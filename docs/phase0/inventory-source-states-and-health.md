# Phase 0 — Inventory: `AgentAction` source states and specialist scheduling/health

**Plan reference:** `docs/NEEDS_ATTENTION_AGENT_IMPLEMENTATION_PLAN.md` §7 (state model) and
§6.3 (`AgentRun` health semantics), tasked from §15 Phase 0 "inventory every direct
`AgentAction` create/update path with its ... source states, projection mapping" and
"observe real scheduler invocations for AR, verify, and recon."

**Scope discipline:** read-only. No file under `src/`, `prisma/`, `scripts/`, `e2e/`, or
`apps/` was edited. No production database was contacted or could be (`.env` is
read-denied). Every claim below is either a direct grep/read citation (`path:line`) or is
explicitly labeled `UNVERIFIABLE-WITHOUT-PROD`.

**Process note (disclosed, not hidden):** early in this task I ran three read-only `git`
commands (`git branch --show-current`, `git log --oneline -- src/lib/needs-attention/`,
`git log --oneline -5`) before I had fully internalized "do NOT run ANY git command." They
changed nothing, but they violate the letter of this task's absolute prohibitions. I stopped
immediately on noticing and used only `Read`/`Bash` (non-git: `grep`, `find`, `sed -n`,
`ls`, `wc`) for everything that follows. Flagging this for the coordinator's own record
rather than omitting it. One incidental fact learned before I stopped — the working tree's
current branch already carries committed Phase 1 work — is reported in §A.6 below because it
is directly relevant to Part A/B and was reconfirmed afterward by file listing alone, not by
further git use.

---

## Verdict summary

- **Part A (states): section 7's mapping is accurate against the code that writes today.**
  Every `AgentAction.status` literal any writer can actually produce is named in §7's
  mapping table, and every literal §7 names is written by at least one specialist. No
  disappearing-work bug on this axis. **But** two independent, hand-maintained copies of the
  status vocabulary already exist in the read/UI layer and have **already drifted** — the
  client-side `AgentActionStatus` type is missing a value the server accepts, a real
  specialist writes, and the UI itself offers as a filter, papered over by two `as
  AgentActionStatus` casts (§A.5, Finding A-3). AR's own write sites use bare string
  literals across four files with no shared constant, unlike verify/recon (§A.5, Finding
  A-2).
- **Part B (scheduling): health is unmeasurable today for verify-agent and recon-agent, not
  merely unmeasured.** Neither has a Vercel-native cron entry; both are documented in their
  own source comments as externally triggered from cron-job.org, whose schedule this
  repository cannot see. Neither writes any durable per-run row to the app's own database —
  a successful zero-item run and a cron that never fired are indistinguishable from Postgres
  alone. Only manual "Run now" invocations are durably recorded (via `AuditLog`), and only
  for owner/admin-triggered runs. This is exactly the gap plan §6.3 says `AgentRun` exists to
  close (§B.2, Finding B-3).

---

## Part A — Source-state vocabulary

### A.1 Method

Grepped every `tx.agentAction.create` / `.updateMany` call site in `src/` (26 sites across 15
files — the write side), confirmed no `AgentAction` row is ever written outside
`tx.agentAction.*` (no raw SQL row writes, no writer in `scripts/` or `prisma/` beyond DDL in
migration files), and confirmed no MCP write tool is live yet: `src/lib/mcp/tools/` contains
six **read-only** tools (`broker-dossier.ts`, `cash-position.ts`, `chase-list.ts`,
`find-load.ts`, `load-packet.ts`, `morning-brief.ts`) and no `propose_action` handler exists
anywhere outside doc comments in `src/lib/mcp/propose-key.ts`. So the `dedupeKey`-bearing
"chat-agent" writer described in the schema's own doc comment
(`prisma/schema.prisma:2046-2054`) is schema-ready but not yet a live writer — today's full
census is exactly three specialists.

Then grepped every bare string-literal comparison (`===`, `!==`, `case "X":`, `.includes(`)
against a `.status` field or an `AgentActionStatus`-typed value across `src/` (read side), and
every UI dropdown/filter option array that names a status literal.

### A.2 The write census (every value actually written, with citations)

Agent constants: `AR_AGENT = "ar-collections"` (`src/lib/ar-agent/execute.ts:68`),
`VERIFY_AGENT = "money-verify"` (`src/lib/verify-agent/run.ts:44`), `RECON_AGENT =
"reconciliation"` (`src/lib/recon-agent/run.ts:44`).

**ar-collections** — no shared per-value constants except a two-element executable-set array;
each status is a bare literal (see Finding A-2):
- `"Proposed"` — schema default (`prisma/schema.prisma:2042`); explicit creates at
  `src/lib/ar-agent/inbound.ts:571`, `src/lib/ar-agent/run.ts:524`.
- `"Sending"` — claim flip, `src/lib/ar-agent/execute.ts:460`.
- `"Approved"` — `execute.ts:395` and `execute.ts:735` (`finalStatus = source === "auto" ?
  "AutoExecuted" : "Approved"` / `row.decidedBy === "agent:auto" ? ... : "Approved"`);
  reply-approve path `execute.ts:947`; idempotent-retry echo `execute.ts:995`.
- `"AutoExecuted"` — same two `finalStatus` sites, `execute.ts:395`, `execute.ts:735`.
- `"Edited"` — `execute.ts:1135`.
- `"Dismissed"` — `execute.ts:821`.
- `"Expired"` — `src/lib/ar-agent/run.ts:206`, `run.ts:212`, `run.ts:793`;
  `src/lib/ar-agent/reply-approve.ts:469`.

**money-verify** — centralized via named exports at `src/lib/verify-agent/run.ts:54-57`
(`VERIFY_OPEN_STATUS="Proposed"`, `VERIFY_STATUS_ACKNOWLEDGED="Acknowledged"`,
`VERIFY_STATUS_DISMISSED="Dismissed"`, `VERIFY_STATUS_EXPIRED="Expired"`):
- Proposed — create, `run.ts:329-339`.
- Expired — `run.ts:277` (self-expiry sweep), `src/lib/verify-agent/decide.ts:128` (stale flip
  on decide).
- Dismissed — `decide.ts:94`.
- Acknowledged — `decide.ts:152`.
- No verify-agent code writes `"Approved"` anywhere (confirmed by grep for the constant and
  for the bare literal in `verify-agent/*.ts`).

**reconciliation** — centralized via named exports at `src/lib/recon-agent/run.ts:54-58`
(`RECON_OPEN_STATUS="Proposed"`, `RECON_STATUS_EXPIRED="Expired"`,
`RECON_STATUS_APPROVED="Approved"`, `RECON_STATUS_ACKNOWLEDGED="Acknowledged"`,
`RECON_STATUS_DISMISSED="Dismissed"`):
- Proposed — creates at `run.ts:736-748`, `src/lib/recon-agent/gmail-poll.ts:1023-1035`,
  `src/lib/gmail/recon-bridge.ts:305-324`.
- Expired — self-expiry sweeps `run.ts:372`, `run.ts:425`, `run.ts:703`; decide-time flips
  `src/lib/recon-agent/decide.ts:164`, `decide.ts:181`.
- Approved — booking-decision flip, `decide.ts:191` (via the shared `flipGuarded` helper,
  `decide.ts:309-313`).
- Acknowledged — `decide.ts:141`.
- Dismissed — `decide.ts:133`; also `src/app/api/agent-actions/bulk-dismiss/route.ts:60` and
  `src/app/api/recon-agent/noise/route.ts:64` (both call the same guarded `updateMany`
  pattern directly, not through `decide.ts`).

**Union of every literal status any writer can produce today:** `{Proposed, Sending,
Approved, Edited, Dismissed, Expired, AutoExecuted, Acknowledged}` — exactly 8 values, no
more. Confirmed by grepping for every `status:` write inside a `tx.agentAction.*` call in
`src/` and tracing every constant/variable used at each site back to its literal.

### A.3 Comparison against plan §7's mapping — Finding A-1 (clean result)

Plan §7's mapping table:

```text
Proposed / Edited       → Open
Sending                 → Processing
Approved / Acknowledged → Resolved only after action-specific verification
AutoExecuted            → Resolved only after action-specific verification
Dismissed               → Dismissed
Expired                 → Expired
Malformed / unknown     → Blocked
```

Named literals: `Proposed, Edited, Sending, Approved, Acknowledged, AutoExecuted, Dismissed,
Expired` — the same 8 values as §A.2's write census, plus the `Malformed / unknown` catch-all
(which by design names no literal — it is what any value *outside* the 8 should map to).

**Finding A-1 — no unmapped-written status, no named-but-unwritten status.** Every status the
code can actually write is named in §7's table; every status §7 names (other than the
catch-all) is written by at least one specialist. This is a positive, disproving result: the
plan's own mapping table does not need revision against the current write vocabulary before
Phase 1 begins.

**Caveat — the mapping is not yet implemented as code.** I searched every pure module already
present under `src/lib/needs-attention/` (see §A.6) for a function that takes a raw
`AgentAction.status` string and returns one of the six `AttentionState` values from
`src/lib/needs-attention/types.ts:120-127` — none exists (`grep` for `sourceStatus`,
`fromAgentActionStatus`, `toAttentionState`, `mapSourceStatus` and for the literal string
`"AgentAction"` inside that directory returns nothing). The projection logic plan §7 describes
is Phase 2 work ("vertical projection slices," plan §15) and has not been written yet — so
"Malformed/unknown → Blocked" is a plan commitment to be *tested* in Phase 2, not a property
of any code I could measure now.

### A.4 Drift hazard — Finding A-2 (structural, ar-collections only)

AR's status vocabulary has no equivalent of `VERIFY_STATUS_*` / `RECON_STATUS_*`. Only one
array is named (`EXECUTABLE_STATUSES = ["Proposed", "Edited"] as const`,
`src/lib/ar-agent/execute.ts:295`); every other value is a bare string literal repeated across
four separate files with no compiler-enforced single source of truth:

| Literal | Sites (non-test) |
|---|---|
| `"Proposed"` | `inbound.ts:571`; `execute.ts:260,262,295`; `run.ts:205,211,524,564,654,741,792`; `reply-approve.ts:466` |
| `"Sending"` | `execute.ts:460` (write), `execute.ts:673` (guarded flip predicate), `execute.ts:723` (reconcile predicate) |
| `"Approved"` | `execute.ts:395,735,947,995` |
| `"AutoExecuted"` | `execute.ts:395,735` |
| `"Edited"` | `execute.ts:1135`; `run.ts:741,792`; `reply-approve.ts:466` |
| `"Dismissed"` | `execute.ts:821` |
| `"Expired"` | `run.ts:206,212,793`; `reply-approve.ts:469` |

By contrast, verify-agent and recon-agent's own logic files import the named constants
(`decide.ts`, `gmail-poll.ts`, `llm-adjudicate.ts`, `recon-bridge.ts` all import from their
agent's `run.ts`) — reducing, though (per Finding A-3) not eliminating, independent copies.
Renaming or adding an AR status today requires a grep across four files with nothing to catch
a missed site at compile time; verify/recon at least centralize the per-agent constant even
though the cross-agent enumerations below still duplicate it.

### A.5 Drift hazard already realized — Finding A-3 (live bug, CONFIRMED)

Two independent, hand-maintained enumerations of the **full 8-value** status vocabulary exist,
and they have drifted:

1. `src/app/api/agent-actions/route.ts:38-47` — `LISTABLE_STATUSES`, 8 values, **correct and
   complete** (includes `"Acknowledged"`, with a doc comment at lines 34-37 explaining why it
   must be listable).
2. `src/lib/hooks/use-agent-actions.ts:25-34` — `AgentActionStatus`, an exported TS union
   type, **7 values** — `Proposed | Sending | Approved | Edited | Dismissed | AutoExecuted |
   Expired`. **`"Acknowledged"` is missing**, even though its own doc comment (line 24) claims
   it "mirrors the route's `LISTABLE_STATUSES`."

This is not hypothetical — it is live in the UI today:

- `src/app/agents/page.tsx:154-155` declares `verifyDecidedStatus`/`reconDecidedStatus` as
  untyped `useState<string>` specifically because the narrower type can't hold every value
  the UI offers.
- `src/app/agents/verify-cards.tsx:32` and `src/app/agents/recon-cards.tsx:67` both offer
  `{ value: "Acknowledged", label: "Acknowledged" }` as a real, clickable filter option.
- `page.tsx:167` computes `const status: AgentActionStatus | string = ...` — a union that TS
  widens to plain `string`, defeating the type at the one place it could still matter.
- `page.tsx:171` and `page.tsx:173` cast the raw state through `as AgentActionStatus` (e.g.
  `(verifyDecidedStatus as AgentActionStatus)`), and `page.tsx:181` casts again
  (`status as AgentActionStatus`) at the call into `useAgentActions`.

Net effect: three separate casts silence the exact compile error that would otherwise catch
this drift, so `AgentActionStatus` has been quietly wrong since it last diverged from
`LISTABLE_STATUSES`, and nothing in `tsc`/lint currently flags it. I did not fix this — Phase
0 is read-only — but it is worth naming as a concrete instance of the class Part A asks me to
hunt for, and a candidate one-line fix (add `"Acknowledged"`, drop the three casts) for
whichever phase owns client-side type hygiene.

`src/app/api/agent-actions/customer-counts/route.ts:15` and
`src/lib/ar-agent/execute.ts:260,262` and `src/lib/mcp/tools/morning-brief.ts:155` each
independently hardcode the bare literal `"Proposed"` a fourth/fifth/sixth time rather than
importing any shared constant — corroborating that AR's "open" status in particular has no
single source of truth anywhere in the tree.

### A.6 Note: Phase 1 work already exists in this working tree

The currently checked-out tree contains `src/lib/needs-attention/{types,schemas,command,
fingerprint,cursor,flags,priority,registry}.ts` (each with a matching `.test.ts`) and a
migration `prisma/migrations/20260804120000_needs_attention_phase1/migration.sql` (218 lines)
that creates `NeedsAttentionItem`, `AttentionCommand`, and `AgentRun` — i.e., real Phase 1
schema and pure-module work already authored, consistent with the state model, command
transitions, and health-value vocabulary the plan describes. This is outside my Part A/B
remit to evaluate (I did not check it for RLS/`FORCE ROW LEVEL SECURITY`/correctness — that is
Phase 1's own gate), and I make no claim about whether this migration has reached the
production `_prisma_migrations` table or `main` — see Gap 3. I surface it only because it
directly informs Part B: it is *why* `AgentRun` doesn't exist in production yet, and confirms
the plan's own framing that health is unmeasurable by design, not by oversight, at the current
production baseline.

---

## Part B — Specialist scheduling and health observability

### B.1 Configured triggers (vercel.json + route code, no production access used)

`vercel.json` (repo root) declares exactly four Vercel-native crons:

```json
{ "path": "/api/cron/billing", "schedule": "0 8 * * *" },
{ "path": "/api/cron/retention", "schedule": "0 4 * * *" },
{ "path": "/api/cron/gmail-watch-renewal", "schedule": "0 5 * * *" },
{ "path": "/api/cron/sync-qbo", "schedule": "0 6 * * *" }
```

But `src/app/api/cron/` contains **nine** route directories: `billing`, `gmail-evidence`,
`gmail-watch-renewal`, `process-jobs`, `recon-agent`, `recon-shadow`, `retention`,
`sync-qbo`, `verify-agent`. Five of the nine — including both remaining specialists the plan
names — have no Vercel-native entry at all.

| Path | In `vercel.json`? | Cadence as configured | Drives | Auth | Sentry schedule registered? |
|---|---|---|---|---|---|
| `/api/cron/billing` | **Yes**, `0 8 * * *` UTC | ar-collections (tail stage, `src/app/api/cron/billing/route.ts:467-496`) + the AR digest itself | `CRON_SECRET` Bearer or `?cron_secret=` (`billing/route.ts:46-54`, verified constant-time via `src/lib/timing-safe.ts:13-32`) | **Yes** — `MONITOR_CONFIGS["billing"]`, `src/lib/cron-monitor.ts:23-28` |
| `/api/cron/retention` | Yes, `0 4 * * *` | unrelated to AR/verify/recon | same auth pattern | Yes |
| `/api/cron/gmail-watch-renewal` | Yes, `0 5 * * *` | unrelated | same | Yes |
| `/api/cron/sync-qbo` | Yes, `0 6 * * *` | unrelated | same | Yes |
| `/api/cron/verify-agent` | **No** | **UNKNOWN** — the route's own doc comment: "Externally triggered (Vercel Hobby allows only daily crons, so drive from cron-job.org on whatever cadence, same as process-jobs)" (`src/app/api/cron/verify-agent/route.ts:9-11`) | money-verify | same `CRON_SECRET` pattern (`route.ts:27-34`) | `monitorCron("verify-agent")` **is** called (`route.ts:41`) but `MONITOR_CONFIGS` has no `"verify-agent"` key (`cron-monitor.ts:22-47`) |
| `/api/cron/recon-agent` | **No** | **UNKNOWN**, same cron-job.org note (`src/app/api/cron/recon-agent/route.ts:11-13`) | reconciliation | same | same gap — no `"recon-agent"` key |
| `/api/cron/recon-shadow` | No | UNKNOWN; dormant A/B ledger, not a card-producing specialist (`recon-shadow/route.ts:9-11`) | (shadow diff only) | same | same gap |
| `/api/cron/gmail-evidence` | No | UNKNOWN, "same as verify-agent/recon-agent" (`gmail-evidence/route.ts:13-14`) | recon evidence intake (upstream of recon-agent, not recon-agent itself) | same | same gap |
| `/api/cron/process-jobs` | No | UNKNOWN; explicitly "NOT in vercel.json — drive it from cron-job.org" (`process-jobs/route.ts:11-13`); accepts a **second** secret, `CRON_JOB_KEY`, documented as "the cron-job.org key the user provisioned" (`process-jobs/route.ts:69-71`) | doc-parse job queue | `CRON_SECRET` **or** `CRON_JOB_KEY` | same gap |

**Finding B-1 (CONFIRMED via code+config — no inference).** verify-agent and reconciliation —
the two specialists the plan names as needing "real scheduler evidence, not source/config
inference" — have no Vercel-native cron entry. Their own source comments say the trigger is
external (cron-job.org), and nothing in this repository records cron-job.org's configured
cadence. `process-jobs/route.ts:69-71`'s `CRON_JOB_KEY` is the single strongest piece of
evidence that cron-job.org is a real, currently provisioned external scheduler for this
project, not a hypothetical fallback — but its actual schedule is invisible from code. Phase
0's instruction to "observe real scheduler invocations for AR, verify, and recon" can be
completed from code+config alone only for AR (via `/api/cron/billing`); verify and recon
cannot.

**Finding B-2 (CONFIRMED).** Even where `monitorCron()` is called for the five externally
triggered crons, `MONITOR_CONFIGS` (`cron-monitor.ts:22-47`) has no entry for any of them. The
file's own comment explains this is deliberate: "Externally scheduled jobs are intentionally
omitted until their schedules are declared in source rather than guessed from observed
cadence" (`cron-monitor.ts:18-21`). `captureCheckInSafely` (`cron-monitor.ts:53-70`) then
calls `Sentry.captureCheckIn(checkIn, undefined)` for these five slugs (the config lookup at
`cron-monitor.ts:87`/`95` resolves to `undefined`) — so Sentry does receive a check-in on every
invocation, but with no declared schedule to compare against it, Sentry cannot compute a
"missed check-in" alert for verify-agent, recon-agent, recon-shadow, gmail-evidence, or
process-jobs. Neither Vercel config nor Sentry-side schedule exists for these five; this
matches the plan's own warning that configuration is not observation, in the specific sense
that here there is not even configuration to (wrongly) treat as observation.

### B.2 What a run durably writes — Finding B-3 (the AgentRun gap, CONFIRMED)

Two channels exist today; neither is a durable per-agent run row.

**1. Manual "Run now" invocations (owner/admin only) ARE durably recorded**, with full
outcome, in `AuditLog`:

- `POST /api/ar-agent/run` → `logAction(org, { action: "arAgent.manualRun", changes: { after:
  result } }, tx)` inside `withOrg` (`src/app/api/ar-agent/run/route.ts:73-87`).
- `POST /api/verify-agent/run` → same pattern, `action: "verifyAgent.manualRun"`
  (`src/app/api/verify-agent/run/route.ts:35-49`).
- `POST /api/recon-agent/run` → same pattern, `action: "reconAgent.manualRun"`
  (`src/app/api/recon-agent/run/route.ts:36-50`).

`AuditLog` (`prisma/schema.prisma:1776-1794`) has `createdAt` and is indexed
`@@index([orgId, createdAt])` — so "did an owner manually trigger recon-agent today, and what
did it return" is answerable from the database today, for manual runs only. Each row's
`changes` column embeds the *entire* run result object (proposed/expired counts, per-org
detail) as JSON, secret-masked (`audit.ts:136`, `maskSecrets`).

**2. Scheduled (cron) invocations of verify-agent and recon-agent write nothing durable.**
`grep -n "notificationLog\|NotificationLog"` against `src/lib/verify-agent/run.ts`,
`src/lib/recon-agent/run.ts`, `src/app/api/cron/verify-agent/route.ts`, and
`src/app/api/cron/recon-agent/route.ts` returns zero hits. Neither cron route nor the library
function it calls creates an `AuditLog` row, a `NotificationLog` row, or any other row that
records "this cron executed at time T" — the only trace of a run is whatever side effect it
happens to have on `AgentAction` rows themselves (a new `Proposed` card, a flip to `Expired`).

Contrast with `/api/cron/billing`'s ar-collections tail stage, which **does** claim a
`NotificationLog` row (`kind: "ar-agent-cron"`, `dedupeKey: <UTC day>`) in its own transaction
**before** calling `runArAgentForOrg` (`billing/route.ts:479-489`). This proves an attempt was
*claimed*, not that it *succeeded*: the claim commits before `runArAgentForOrg` is even
invoked, so a `runArAgentForOrg` that throws on its very first statement still leaves the claim
row standing. The surrounding `try/catch` (`billing/route.ts:490-496`) does capture that throw
into `arAgent = { error: true }`, which **does** propagate to `orgErrors`/`failed` and flips
the whole cron's Sentry check-in to `"error"` (`billing/route.ts:112-114`, `123-129`) — so a
hard AR-agent failure is at least visible in Sentry, for AR specifically. But the claim row
itself carries no outcome (no count, no success/failure flag), and there is no equivalent claim
of any kind for verify-agent or recon-agent.

The only count-bearing artifact of a verify/recon cron run — proposed/expired counts, per-org
error flags — lives in the HTTP response body and in one structured `console.info`/
`console.error` JSON line (`cron-monitor.ts:102-113`). Both are ephemeral: visible only through
whatever external log capture (Vercel function logs, a log drain, or a Sentry breadcrumb)
happens to retain them, and neither is queryable from the application's own Postgres database.

**Finding B-3 (this is precisely the gap plan §6.3 names, CONFIRMED, not inferred).** Take
plan §6.3's own example: "an observed run completed successfully within the source window,
including a valid run that produced zero items," which must read as `Healthy`. For verify-agent
or recon-agent, a scheduled run that executes, finds zero new findings, and expires zero stale
cards leaves **zero** trace in the database — identical to the cron never having fired. An
observer with only Postgres access (the access this plan's health model assumes, since
`AgentRun` is a Postgres table) cannot tell these two situations apart today. This is not a
design opinion; it follows directly from the grep results above — no code path writes a
per-run marker for either of these two crons.

### B.3 Per-org enable/disable — the "Disabled" health value

- reconciliation and money-verify each have a durable, per-org kill switch in `AppConfig`,
  keyed `automation_recon_agent:{orgId}` / `automation_verify_agent:{orgId}`
  (`src/lib/automation-prefs.ts:20-25`), **default ON** when the row is absent
  (`automation-prefs.ts:31-33`: `enabled(value) { return value !== "off" }`), read once per
  org per cron pass via `automationEnabled(orgId, key)` (`cron/verify-agent/route.ts:51`,
  `cron/recon-agent/route.ts:53`). This makes plan §6.3's "Disabled: the source preference is
  off" a genuinely measurable, per-org, queryable fact today for these two specialists.
- ar-collections has a **separate, independently implemented** kill switch —
  `ArAgentConfig.enabled` plus a three-value `autonomy` (`"draft-only" | "auto-level-1" |
  "full-auto"`), defaults `{ enabled: true, autonomy: "draft-only" }`
  (`src/lib/ar-agent/config.ts:41-52`), doc-commented as "checked at cron entry AND executor"
  (`config.ts:40`). Traced its storage: `getArAgentConfig`/`setArAgentConfig`
  (`config.ts:103-124`) persist through `getOrgConfig`/`setOrgConfig`
  (`src/lib/org-config.ts:19-39`) under key `AR_AGENT_CONFIG_KEY = "ar_agent_config"`
  (`config.ts:27`) as one JSON blob, into the **`OrgConfig`** table
  (`tx.orgConfig.upsert({ where: { orgId_key: { orgId, key } }, ... })`,
  `org-config.ts:36-38`) — a genuinely **third** storage mechanism, distinct from both
  reconciliation/money-verify's `AppConfig` (§ above, global table with the orgId
  string-concatenated into the key) and from `AgentAction` itself. Three specialists, three
  different places to look for "is this one on." Enumerating the actual per-org values across
  every live organization is the separate Phase 0 deliverable ("record current AR
  configuration ... from the live system," plan §15) — that needs production access I do not
  have; see Gap 4.

### B.4 A directly observed instance of red-team risk #3 (audit writer fail-open)

While tracing what a run durably writes, I read `logAction` in full
(`src/lib/audit.ts:109-146`). Both its doc comment and its code confirm: it wraps
`tx.auditLog.create` in a `try/catch`, and on **any** failure calls `captureError` (Sentry) and
returns — it never re-throws (`audit.ts:142-145`; the comment at line 111 and the inline
comment at 143 both say, verbatim, "Fail-open: never break the caller's mutation because audit
logging failed"). This is a direct, live confirmation of plan §0.1 risk 3 ("the general audit
writer is fail-open even on current money/outbound call paths") for this one call path — not
an inference from a docstring elsewhere. It matters for Part B specifically because §B.2's
entire manual-run observability channel depends on this exact writer: if `auditLog.create`
fails (a transient RLS denial, a connection blip) while a manual verify/recon/AR run's outcome
is being recorded, the run still returns success to the caller, but the durable "it ran and
here's what happened" record silently never lands, and nothing propagates except a Sentry
event. I did not enumerate every money/outbound call path that uses `logAction` — that is the
fuller risk-3 reproduction, presumably a separate Phase 0 report — this is offered as
corroborating evidence with the exact citation for whoever owns that write-up.

---

## Gaps / `UNVERIFIABLE-WITHOUT-PROD`

1. **Actual cadence of verify-agent, recon-agent, recon-shadow, gmail-evidence,
   process-jobs.** Driven by cron-job.org, an external SaaS whose schedule configuration is
   not present in this repository. `UNVERIFIABLE-WITHOUT-PROD`. Settled by: logging into the
   cron-job.org account tied to `CRON_JOB_KEY` and reading its configured schedules, or
   pulling Vercel/Sentry function-invocation logs for these five paths over a representative
   window and measuring observed inter-arrival times.
2. **Whether any of these five crons has, in practice, ever successfully completed in
   production.** `UNVERIFIABLE-WITHOUT-PROD`. Settled by: querying production `AgentAction`
   for rows with `agent IN ('money-verify','reconciliation')` whose `createdAt` cannot be
   attributed to a same-day `AuditLog` row with `action IN
   ('verifyAgent.manualRun','reconAgent.manualRun')` for that `orgId` — a `createdAt` with no
   matching manual-run audit row that day is presumptive cron-produced evidence — or by
   querying Sentry directly for check-ins on the `verify-agent`/`recon-agent` monitor slugs.
3. **Whether `20260804120000_needs_attention_phase1` and
   `20260804010000_mcp_phase1_propose_dedupe` (§A.6) have reached the production
   `_prisma_migrations` table, or exist only in this local working tree / an unmerged
   branch.** Not determinable from file contents alone. Settled by: `prisma migrate status`
   against the production connection string — already an explicit, separately assigned Phase
   0 deliverable (plan §15: "record git ancestry, `prisma migrate status`, live
   `_prisma_migrations`").
4. **Per-organization current AR autonomy configuration** (`draft-only` / `auto-level-1` /
   `full-auto`) **and each specialist's enable flag, across every live organization.**
   Requires production DB access; out of scope for this report, but the exact storage is
   traced in §B.3 for whoever runs that query: reconciliation/money-verify's flags are
   `SELECT key, value FROM "AppConfig" WHERE key LIKE 'automation_%'` (one row per
   `{feature}:{orgId}`, absent row = enabled); AR's config is one JSON blob per org, `SELECT
   "orgId", value FROM "OrgConfig" WHERE key = 'ar_agent_config'` (absent row = defaults,
   `{ enabled: true, autonomy: "draft-only" }`).
