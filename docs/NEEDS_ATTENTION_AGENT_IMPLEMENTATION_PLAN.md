# BillingClerk Needs Attention — Agent System Implementation Plan

**Status:** Phase 0-ready; Phases 1–7 are blocked until the Phase 0 owner sign-offs and red-team gates in this document close

**Prepared:** 2026-08-04

**Scope:** replace the current Agent Inbox experience with one beginner-friendly, high-accuracy work queue while preserving the specialist AR, verification, reconciliation, reply, and MCP safety boundaries

**Compatibility route:** `/agents` remains valid; the visible product name becomes **Needs attention**

## 0. Executive decision

Build one human-facing queue over several narrow specialist workflows.

Do **not** build a monolithic autonomous “super-agent,” and do not expose the underlying agent names as the primary navigation. The product should feel like one reliable operations assistant:

```text
untrusted source
  → deterministic normalization and provenance
  → specialist proposal
  → server-side policy gates
  → idempotent Needs attention item
  → human review and confirmation
  → live re-check
  → transactional specialist effect
  → authoritative outcome verification
  → monitoring and continuous evaluation
```

The first release is intentionally human-controlled:

- no autonomous payment booking;
- no autonomous broker replies;
- no autonomous high-risk email;
- no LLM-selected recipient, load, invoice, or amount;
- no confidence score used as authorization or priority;
- no hidden or bulk dismissal of consequential work;
- automatic work is limited to safe maintenance such as dedupe, expiry, projection repair, and stuck-run reconciliation.

“Very high accuracy” comes from restricting what the model may decide, using deterministic rules for money and identity, requiring abstention when evidence is insufficient, verifying live state before every effect, and measuring outcomes. It does not come from asking a larger model to sound more certain.

### 0.1 Current gate status

Two independent Luna/max adversarial reviews rejected the initial draft for implementation beyond discovery. Their confirmed plan gaps are incorporated below, and a separate Luna/max final adjudication then resolved every blocker and major finding and returned **PHASE 0 READY**. The resulting authorization boundary is:

- **Phase 0 may begin:** it is measurement, inventory, contract ratification, and live proof only.
- **Phase 1 may not begin** until the owner signs the priority/SLA and role/action matrices; the schema includes tenant-safe relations and a complete command state machine; live migration ancestry is settled; and the non-bypass RLS test design is accepted.
- **Phase 2 may not begin** until every `AgentAction` writer has an explicit projection strategy and a static guard can prevent new bypass writes.
- **Phase 3 may not begin** until each source has passed a vertical read-only projection slice and source/projection parity is zero.
- **Phase 4 may not begin** until payment booking is concurrency-safe across every writer, Resend has a durable unknown-outcome/idempotency contract, critical audit is fail-closed for high-impact paths, and effect-time authorization is linearizable.

**Gatekeep, 2026-08-04 (Fable 5, after a six-dimension Opus/Sonnet review panel and an adversarial refutation pass): APPROVED WITH CONDITIONS.** Twenty-eight raw findings, six adversarially verified, five upheld. All eleven conditions are applied to this document; the material ones changed the plan rather than annotating it:

- MCP write capability now requires a fresh consent, because every existing grant was approved against a deployed read-only promise (§14 rule 13, Phase 6). This was the sole surviving BLOCKER.
- Credential attribution is now schema, not prose, on both `NeedsAttentionItem` and `AttentionCommand` (§6.1, §6.2, §8) — DEFECT_LOG C-19 cannot be retrofitted onto rows already written.
- The `reconcileSendingActions` "locked design" is now explicitly named as a Phase 4 rework target rather than silently contradicted (§9, §18, Phase 4).
- Migration ancestry now states the real directory names and a mandatory landing order, because the dedupe migration this plan depends on is not yet in the tree (§6.5).
- Zero-headroom LOC pins are now tabulated, so Phase 2 budgets extractions instead of discovering CI failures (§18).

**The single largest risk the gate identified:** this plan repeatedly asserts invariants that override code the repository has explicitly marked deliberate — a docstring reading "locked design," a shipped consent screen, a documented `skipIf` convention — without naming that code. An implementer following the plan faithfully will collide with comments saying *do not change this*, and under deadline pressure the code's explicit "locked" beats the plan's implicit "must change." Plans that must override entrenched code have to name the entrenchment. Every condition applied above does.

The red-team call-path audit found pre-existing risks that Phase 0 must reproduce or disprove against the actual system before they are called production defects:

1. `markPaidTx` appears to read and then update without a row lock/exact CAS and without branching on the affected-row count.
2. Resend transport ambiguity appears to collapse into `bounced` or later inferred `sent`, while no Resend-specific attempt ledger proves the outcome.
3. the general audit writer is fail-open even on current money/outbound call paths;
4. the current recon model path interpolates untrusted evidence into a system-level prompt;
5. current AR configuration already supports `auto-level-1` and `full-auto`, so a human-only rollout is not true until participating organizations are inventoried and explicitly placed in `draft-only`.

No later phase may waive these with a UI warning. The live call path must be observed, failure-injected, and then either fixed or documented as disproven.

## 1. Why the current surface must change

The current Agent Inbox exposes implementation structure instead of user intent. A beginner must understand Proposed, Verify, Recon, Decided, agent-specific controls, active pauses, and multiple status vocabularies before answering the basic question: **What needs my attention now?**

### 1.1 Measured production baseline

The discovery pass measured the deployed system and production data before proposing the redesign. At that observation point:

| Finding | Measured result | Product consequence |
|---|---:|---|
| Open work | 85 items | The queue is real operational work, not an empty demo surface. |
| Open AR | 7 | Collections is a minority of the visible backlog. |
| Open Verify | 31 | Every item was older than seven days. |
| Open Recon | 47 | 36 were older than seven days. |
| Open items older than seven days | 67 | Tabs and passive badges are not producing timely decisions. |
| Expired vs human decisions, trailing 30 days | 403 vs 17 | Expiry is dominating useful human review. |
| Expired reconciliation rows | 264 | The current 200-row cap makes at least 64 rows unreachable through the existing list contract. |
| AR approvals, trailing 30 days | 3 | All correlated to `skipped-untrusted-email`; no email was sent although history displayed Approved. |
| Verify/recon automation preferences | 4 disabled | “Automation health” cannot be inferred from the presence of UI or static configuration. |
| AR scheduled run | Healthy at measurement time | This is the only specialist with demonstrated scheduled activity in that pass. |

These are baseline observations, not permanent constants. Phase 0 must remeasure them and capture the query timestamp, organization scope, deployed commit, API build, database identity, and scheduler evidence.

### 1.2 Product diagnosis

The underlying specialist safety work is valuable. The failure is the coordination layer:

- agent names and internal lifecycle labels dominate the information architecture;
- the same business object can require attention in different tabs;
- a user sees “Approved” without a verified real-world outcome;
- list length is used where an exact database count is required;
- the 200-row limit turns pagination into data loss;
- automation settings and run health are mixed with the work queue;
- confidence and reasoning are easier to notice than evidence and consequence;
- status changes do not always answer “what actually happened?”

## 2. Product outcome

The redesigned surface must let a beginner answer five questions without learning the agent architecture:

1. What needs attention?
2. Why does it matter?
3. What evidence supports it?
4. What exactly will happen if I act?
5. What actually happened after I acted?

The implementation must preserve expert depth through progressive disclosure and specialist deep links, while the default view remains a single ranked queue.

### 2.1 Information architecture

```text
Needs attention
├── Header: exact open count, last updated, refresh
├── Automation health: compact exceptions only
├── Filters: All, Now, Today, Review, task type, search
├── Ranked work
│   ├── Now
│   ├── Today
│   └── Review
├── Activity
└── Task detail Sheet / mobile full-screen panel
```

There are no primary AR, Verify, Recon, Reply, or Chat Agent tabs. Those remain implementation domains behind a shared task contract.

### 2.2 User-facing language

| Internal concept | User-facing concept |
|---|---|
| Agent Inbox | Needs attention |
| Proposed | Needs review |
| Verify agent | Load and billing check |
| Recon agent | Payment match / payment exception |
| AR agent | Collections |
| Reply agent | Broker reply |
| Chat agent | Suggested from chat |
| Approved | Action-specific verb, such as Send reminder, Mark paid, Acknowledge, or Create follow-up |
| Decided | Activity |
| Sending | Processing — outcome not yet known |
| Agent reasoning | Why this was flagged |

Generic “Approve” is prohibited when a more exact verb exists.

## 3. Research basis

This plan was produced from three parallel research tracks—agent accuracy, novice human-AI UX, and repository architecture—followed by an integrated repository-specific synthesis. All development research and review workers used `gpt-5.6-luna`, maximum reasoning, and the fast service tier. No Bedrock model or external review process was used.

The design applies these primary-source findings:

- [NIST AI RMF Core](https://airc.nist.gov/airmf-resources/airmf/5-sec-core/) treats governance, mapping, measurement, and management as continuous lifecycle work. The plan therefore has measurable gates, production monitoring, safe deactivation, and explicit human oversight rather than a one-time “model approved” milestone.
- [OpenAI evaluation best practices](https://developers.openai.com/api/docs/guides/evaluation-best-practices) recommends task-specific, production-representative, continuous evals calibrated with human feedback. The plan uses per-action datasets and metrics instead of one aggregate accuracy score.
- [Anthropic’s agent guidance](https://www.anthropic.com/engineering/building-effective-agents) recommends the simplest composable architecture that works and predictable workflows for well-defined tasks. BillingClerk therefore keeps narrow specialist workflows and does not add a general agent framework initially.
- [OpenAI agent safety guidance](https://developers.openai.com/api/docs/guides/agent-builder-safety) emphasizes structured data flow, isolation of untrusted content, tool confirmation, and evals. Email, documents, model text, and MCP input remain untrusted data; they never select privileged tools or bypass server policy.
- [Microsoft’s Human-AI Interaction Guidelines](https://www.microsoft.com/en-us/research/publication/guidelines-for-human-ai-interaction/) support designing from human needs, exposing system limits, enabling correction, and handling failure across the full interaction lifecycle.
- [WCAG 2.2 error prevention for financial actions](https://www.w3.org/WAI/WCAG22/Understanding/error-prevention-legal-financial-data.html) requires a way to review, confirm, correct, or reverse important submissions. Money-bearing and external actions use explicit review and confirmation.
- [AWS guidance on idempotent APIs](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/) supports caller intent keys, atomic receipt/effect handling, semantically equivalent retries, and reconciliation after ambiguous outcomes.
- [Calibration research](https://proceedings.mlr.press/v70/guo17a.html) shows neural-network confidence can be poorly calibrated. Raw model confidence is not displayed as fact or used to authorize effects.
- [Selective classification](https://proceedings.neurips.cc/paper/2017/hash/4a8423d5e91fda00bb7e46540e2b0cf1-Abstract.html) and [learning to defer](https://proceedings.neurips.cc/paper/2018/hash/09d37c08f7b129e96277388757530c72-Abstract.html) support trading coverage for lower risk and routing uncertain cases to people. Abstention is a successful safe outcome.

## 4. Fixed safety and autonomy contract

### 4.1 Separation of responsibilities

The model may:

- extract bounded structured fields from untrusted text;
- classify an item into a strict allowlisted action type;
- summarize already-authorized evidence;
- suggest search terms or draft language;
- abstain and provide a bounded reason code.

Deterministic application code must:

- resolve organization, role, and membership;
- resolve entity identity under tenant scope;
- parse and compare integer cents;
- compute eligibility, due dates, caps, cooldowns, and suppression;
- determine allowed actions;
- re-read live state before an effect;
- claim work atomically;
- execute through the existing specialist decider;
- verify the authoritative domain outcome;
- write the critical audit record.

The human must initially authorize:

- every payment-state mutation;
- every outbound collections email;
- every broker reply or promise/dispute workflow;
- every action that changes an invoice, load, recipient, amount, or external system.

### 4.2 Accuracy vocabulary

Every task has a `decisionClass`:

```text
deterministic_exact
deterministic_exception
model_suggestion
insufficient_evidence
blocked_by_policy
stale_at_decision
```

Every task may have an evidence grade, such as `Complete`, `Partial`, `Conflicting`, or `Untrusted`. Initial releases do not persist or display `confidenceBps`.

A numeric confidence may be added only when all are true:

1. it has a precise semantic definition for one action type;
2. it is calibrated on representative held-out data for that action and data slice;
3. expected calibration error, reliability plots, Brier score, and high-confidence precision are published;
4. drift is monitored by model, prompt, source, organization type, and time window;
5. it is never the only authorization control.

### 4.3 Release metrics

Metrics are reported per action type, not only in aggregate:

- proposal precision and recall;
- coverage and abstention rate;
- selective risk at each coverage level;
- wrong-entity, wrong-load, wrong-invoice, wrong-recipient, and wrong-cents rate;
- stale-at-decision rate;
- duplicate-effect rate;
- unknown-outcome rate and age;
- human overturn rate and reason;
- calibration metrics if calibrated confidence exists;
- queue time-to-first-review and time-to-resolution;
- projection drift and projection lag.

Hard invariants have a target of zero:

- cross-tenant read or write;
- unauthorized effect;
- wrong load, invoice, recipient, or cent amount;
- duplicate external send or duplicate financial mutation;
- reply claim treated as proof of payment;
- provider acceptance reported as delivery;
- successful UI result without authoritative outcome verification;
- malformed or unknown action silently hidden.

### 4.4 Future autonomy gate

Autonomy expansion is not part of this implementation. A later action-specific proposal may be considered only for reversible, low-impact actions after:

- a separately approved policy and kill switch;
- a versioned, production-representative dataset with blinded expert gold labels;
- one evaluation unit defined as one attempted business/external effect, not one model answer;
- wrong facts, unauthorized effects, duplicates, stale decisions, and `Unknown` outcomes all counted as failures;
- abstentions measured separately and an owner-ratified minimum coverage and production-volume floor;
- a 95% one-sided exact Clopper–Pearson lower confidence bound of at least 99.5% precision for the exact eligible action/model/prompt/policy/source slice;
- at least 598 independent zero-error eligible outcomes for that bound, or the larger exact sample required when errors occur;
- a declared method for tenant clustering and family-wise confidence across evaluated slices;
- zero critical invariant failures in shadow mode;
- at least 30 consecutive stable days and the statistically required sample size, whichever is later;
- one opted-in organization canary;
- successful rollback and incident drills.

The dataset, sample count, and 30-day stability clock reset after any behavior-changing model, prompt, parser, registry, policy, provider, or source-format change. Dismissal and suppression are not “low impact” unless reversibility and recovery are explicitly proven.

Money booking, recipient selection, and free-form outbound communication remain human-authorized even if a future model meets a statistical gate.

Phase 0 must inventory the live AR autonomy setting for every organization. A Needs attention canary may include an organization only after its owner explicitly confirms `draft-only`. Broad rollout must not silently rewrite another organization’s autonomy; the organization either accepts the human-controlled policy or remains outside the new decision surface until a separately approved compatibility policy exists.

## 5. Target architecture

Use a hybrid architecture:

1. Keep `AgentAction` as the proposal and specialist compatibility spine.
2. Add a narrow materialized `NeedsAttentionItem` projection for exact counts, ordering, filters, stable cursors, lifecycle, and future non-agent attention sources.
3. Add source-specific adapters and a server-only action registry for evidence, allowed decisions, specialist delegation, and verified outcomes.
4. Add `AttentionCommand` before the unified surface can execute decisions.
5. Add minimal `AgentRun` records so health is measured rather than inferred.
6. Add a source-specific Resend attempt ledger before exposing outbound decisions; do not mistake it for a generic outcome table.
7. Keep existing domain ledgers as outcome truth.

```text
cron / webhook / manual run / MCP
                  │
                  ▼
          specialist producer
          ├── AgentAction
          ├── NeedsAttentionItem
          └── AgentRun
                  │
          same tenant transaction
                  │
                  ▼
       Needs Attention read service
          ├── projection query
          ├── batched source facts
          └── handler registry
                  │
                  ▼
          normalized task DTO
                  │
                  ▼
              web / MCP

human decision
      │
      ▼
AttentionCommand + version/fingerprint CAS
      │
      ▼
server registry → existing specialist decider
      │
      ├── local DB effect → authoritative domain ledger
      └── external effect → provider-attempt ledger → provider
                              │
                              ▼
                    reconciliation when ambiguous
      │
      ▼
authoritative read-back verification
      │
      ▼
command receipt + queue outcome cache
```

The projection is a work-management index, not business truth. A repair job can rebuild it from sources without changing a load, invoice, payment, email, or follow-up.

## 6. Data model

Exact Prisma names may be adjusted for repository conventions during Phase 1, but the semantics and indexes are gates.

### 6.1 `NeedsAttentionItem`

Required fields:

```prisma
model NeedsAttentionItem {
  id                String   @id @default(cuid())
  orgId             String
  sourceType        String   // AgentAction initially
  sourceId          String
  sourceAgent       String
  // Which credential produced this row. Required (never inferred at read time):
  // DEFECT_LOG C-19 says a delegated-credential surface must record WHICH
  // credential acted, and that attribution cannot be retrofitted onto rows
  // already written. No foreign key on grant/client: revoking a grant or
  // deleting an OAuth client must not erase the evidence of what it did — the
  // same rationale as McpGrant.clientId being a scalar.
  sourceChannel     String   // "agent" | "web" | "telegram" | "mcp"
  sourceClientId    String?  // OAuth client id for MCP-originated rows, else NULL
  sourceGrantId     String?  // McpGrant id for MCP-originated rows, else NULL
  kind              String
  actionType        String
  entityType        String
  entityId          String
  customerId        String?
  loadId            String?
  reasonCode        String
  sourceStatus      String
  sourceFingerprint String

  state             String   @default("Open")
  executionState    String   @default("NotStarted")
  decisionClass     String?
  evidenceGrade     String?
  policyVersion     String?

  priorityTier      String   @default("Review")
  priorityRank      Int
  priorityAt        DateTime
  businessDueAt     DateTime?
  slaDueAt          DateTime?
  availableAt       DateTime @default(now())

  blockedReason     String?
  outcomeCode       String?
  outcomeRef        String?
  outcomeVerifiedAt DateTime?
  resolvedAt        DateTime?

  version           Int      @default(1)
  createdAt         DateTime @default(now())
  updatedAt         DateTime @updatedAt

  org               Organization       @relation(fields: [orgId], references: [id], onDelete: Cascade)
  commands          AttentionCommand[]

  // Composite tenant key used by AttentionCommand's tenant-safe foreign key.
  @@unique([orgId, id])
  @@unique([orgId, sourceType, sourceId])
  @@index([orgId, state, priorityRank, priorityAt, createdAt, id])
  @@index([orgId, kind, state, priorityRank, priorityAt, createdAt, id])
  @@index([orgId, sourceAgent, state, priorityRank, priorityAt, createdAt, id])
  @@index([orgId, customerId, state, priorityRank])
  @@index([orgId, loadId, state, priorityRank])
  @@index([orgId, updatedAt])
}
```

Boundaries:

- do not copy raw email, document text, full `AgentAction.payload`, prompt, model trace, or unbounded reasoning;
- `customerId` and `loadId` are convenience pointers and must be re-scoped under `withOrg` before use;
- `sourceFingerprint` is `vN:` plus a SHA-256 digest of handler-declared decision-relevant source state;
- `priorityRank` and `priorityAt` are deterministic snapshots for pagination;
- `outcomeCode` and `outcomeRef` are presentation caches, never the authoritative effect ledger;
- `version` increments **only when `sourceFingerprint` changes** — that is, only on a decision-relevant change. Projection repair, re-ranking, priority recomputation, and backfill must not increment it. This rule is a gate, not a detail: `version` is the decision CAS token, and the natural implementation (bump on every sync) would make background repair `409` every open decision on the page.

Every handler must declare its canonical fingerprint inputs. Depending on the action, those include financial status and cents, load eligibility/COD state, evidence identity and consumption state, recipient and recipient provenance, policy version, kill switch/autonomy, cooldown/cap, reply/follow-up state, and provider-relevant facts. Tests mutate each declared dependency and require stale rejection before effect.

### 6.2 `AttentionCommand`

Required fields:

```prisma
model AttentionCommand {
  id                  String   @id @default(cuid())
  orgId               String
  itemId              String
  requestId           String
  payloadHash         String
  decision            String
  expectedVersion     Int
  expectedFingerprint String
  // Processing | Succeeded | Failed | Unknown | Reconciled | Rejected
  status              String   @default("Processing")
  resultCode          String?
  resultJson          String?
  providerAttemptRef  String?
  dispatchedAt        DateTime?
  completedAt         DateTime?
  reconciledAt        DateTime?
  actorUserId         String
  actorEmail          String?
  actorRole           String?
  // WHICH CREDENTIAL decided, not merely which human. Required: this is the
  // repository's first write ledger reachable by a delegated credential, and
  // DEFECT_LOG C-19 requires the attribution to exist BEFORE the credential
  // gains write capability — a row written without it can never be repaired.
  // actorChannel is NOT NULL so "we forgot to set it" is a constraint
  // violation rather than a silent NULL that reads as a web decision.
  actorChannel        String   // "web" | "telegram" | "mcp"
  actorClientId       String?  // OAuth client id when actorChannel = "mcp"
  actorGrantId        String?  // McpGrant id when actorChannel = "mcp"; no FK
  createdAt           DateTime @default(now())
  updatedAt           DateTime @updatedAt

  org                 Organization       @relation(fields: [orgId], references: [id], onDelete: Cascade)
  item                NeedsAttentionItem @relation(
    fields: [orgId, itemId],
    references: [orgId, id],
    onDelete: Restrict
  )
  // OMITTED IN PHASE 1. Prisma cannot carry a one-sided relation, and §6.5
  // defers OutboundSendAttempt to a Phase 4 prerequisite migration — so this
  // field is added in the SAME migration that creates that table, not before.
  // Phase 1 therefore creates exactly three tables.
  // sendAttempts     OutboundSendAttempt[]

  // Composite tenant key used by an optional provider-attempt relation.
  @@unique([orgId, id])

  @@unique([orgId, requestId])
  @@index([orgId, itemId, createdAt])
  @@index([orgId, status, updatedAt])
}
```

Rules:

- same tenant, request ID, and payload hash returns the original semantic result;
- same request ID with a different payload hash returns `409`;
- local database effects, critical audit, and the receipt are written atomically;
- a lost source CAS transitions the command to terminal `Rejected` with `stale` or `already_decided`; it never leaves a false `Processing` row;
- process death before dispatch is recovered from the persisted claim and must not invoke the effect a second time automatically;
- ambiguous post-dispatch outcomes become terminal `Unknown` and enter reconciliation;
- `Unknown` is never blindly replayed;
- the only state transition out of `Unknown` is reconciliation to `Reconciled`; terminal commands never transition back to `Processing`;
- `resultJson` is strict-schema, redacted UTF-8 with an 8 KiB maximum enforced by Zod and a database check; it is not an effect ledger;
- the request payload hash and fingerprint use versioned canonical JSON and reject unsupported values rather than dropping them;
- queue items with command history are retained; the item relation is `RESTRICT`, not cascading deletion;
- `actorChannel` is written server-side from the resolved session, never from request input, and a decision path that cannot name its channel must fail closed rather than default to `"web"`.

### 6.3 `AgentRun`

Minimum fields:

```prisma
model AgentRun {
  id            String    @id @default(cuid())
  orgId         String
  agent         String
  trigger       String
  status        String    // Running | Succeeded | Failed | Partial | Skipped
  startedAt     DateTime
  heartbeatAt   DateTime?
  finishedAt    DateTime?
  errorCode     String?
  correlationId String?
  createdAt     DateTime  @default(now())
  updatedAt     DateTime  @updatedAt

  org           Organization @relation(fields: [orgId], references: [id], onDelete: Cascade)

  @@index([orgId, agent, startedAt])
  @@index([orgId, status, startedAt])
}
```

Do not put prompts, raw model output, email bodies, access tokens, or full traces in this table.

Health semantics are source-specific and ratified in Phase 0:

- Disabled: the source preference is off.
- Setup needed: enabled but required credentials/configuration are missing.
- Never run: enabled and configured with no observed attempt.
- Running: terminal status absent and `heartbeatAt` remains inside the source timeout.
- Delayed: no meaningful success inside the observed schedule/SLA window.
- Error: the latest terminal attempt failed or remained partial with no later success.
- Healthy: an observed run completed successfully within the source window, including a valid run that produced zero items.
- Health unavailable: the scheduler/run path cannot be measured.

A missing heartbeat past the source threshold becomes stale/error, never indefinitely healthy.

### 6.4 `OutboundSendAttempt` — required before AR decisions

`DunningEvent` remains the business collections ledger and `GmailSendAttempt` remains Gmail-specific. The current Resend path needs its own durable attempt/idempotency truth before Phase 4 can expose AR decisions:

```prisma
model OutboundSendAttempt {
  id                String    @id @default(cuid())
  orgId             String
  commandId         String?
  sourceActionId    String
  provider          String    // "resend" initially
  requestId         String
  payloadHash       String
  recipientHash     String
  // PreDispatch | Processing | Accepted | Failed | Unknown | Reconciled
  status            String    @default("PreDispatch")
  providerMessageId String?
  errorCode         String?
  dispatchedAt      DateTime?
  acceptedAt        DateTime?
  reconciledAt      DateTime?
  createdAt         DateTime  @default(now())
  updatedAt         DateTime  @updatedAt

  org               Organization      @relation(fields: [orgId], references: [id], onDelete: Cascade)
  command           AttentionCommand? @relation(
    fields: [orgId, commandId],
    references: [orgId, id],
    onDelete: Restrict
  )

  @@unique([orgId, requestId])
  @@index([orgId, sourceActionId, createdAt])
  @@index([orgId, status, updatedAt])
}
```

Phase 0 must verify the installed Resend call path and current provider support for an idempotency key. The stable server-derived `requestId` is sent to the provider when supported. If the provider cannot guarantee idempotency and the outcome is ambiguous, the attempt remains `Unknown`, requires provider/manual reconciliation, and cannot be resent from UI or MCP. `Accepted` means provider acceptance, never delivery.

The attempt row contains hashes and bounded identifiers, not the raw body. Recipient and message business facts remain in the tenant domain ledger.

The implementation also adds the inverse collection fields to `Organization` for every new tenant model. Prisma validation and migration tests must prove that the optional composite command relation is accepted without creating a cross-tenant or cascade path; if Prisma cannot express it safely, use a tenant-scoped scalar `commandId` plus an explicit database composite foreign key in the migration and keep the application query scoped by both columns.

### 6.5 RLS and migration requirements

Every new table is tenant-owned and must:

- include `orgId` and a tenant-safe organization foreign key;
- enable and `FORCE ROW LEVEL SECURITY`;
- use the standard `tenant_isolation` `USING` and `WITH CHECK` policy;
- remain outside `BOOTSTRAP_EXEMPT`;
- have cross-tenant read/write tests;
- avoid Prisma nullable `{ not: ... }` semantics unless excluding `NULL` is intentional;
- use partial unique indexes for any future uniqueness rule scoped to a nonterminal status.

Exact names, verified against the tree (the plan previously described these generically, and `AGENTS.md` names the baseline incorrectly):

- the live baseline directory is **`prisma/migrations/0_squashed_baseline`**, not `0_init`;
- the MCP dedupe migration is **`prisma/migrations/20260804010000_mcp_phase1_propose_dedupe`**.

**Landing order is mandatory, because the dedupe migration is not yet in the tree.** It exists only on the parked branch `mcp/phase1-agent-inbox` (commit `ff25dd7`) — not on `main`, not in production's `_prisma_migrations`, and not in either open PR. Phase 1's own hard gate requires "migration ancestry contains one MCP dedupe key/index," so authoring Phase 1's migration before the dedupe migration lands would produce exactly the defect the gate exists to prevent: the dedupe migration merging afterwards while carrying an *earlier* timestamp than an already-applied migration. Required order:

1. merge PR #304 and PR #306;
2. rebase `mcp/phase1-agent-inbox` onto `main` and land `ff25dd7` (migration + `src/lib/mcp/propose-key.ts`);
3. confirm `20260804010000` still sorts after every migration applied to production at land time, and re-date it if not;
4. record `prisma migrate status` and live `_prisma_migrations`;
5. only then author the Phase 1 migration.

The first migration is additive and ordered after the MCP `AgentAction.dedupeKey` migration. It must not duplicate that key or its partial unique index. The Resend attempt ledger may ship as a separate additive Phase 4 prerequisite migration so read-only phases do not carry an unused provider table.

RLS proof is a live gate, not an optional unit test. It runs as a **phase-gate job with `RLS_APP_DATABASE_URL` supplied**, through a real `NOBYPASSRLS` application login, and the phase handback must include evidence that the suite RAN rather than skipped. It does **not** invert the repository's existing convention: `src/lib/rls-behavior.test.ts` and `rls-coverage.test.ts` deliberately `describe.skipIf` when no database is configured so a DB-less developer or owner-only pipeline is never blocked, and that stays. The new tables' behavior tests are added to `src/lib/rls-behavior.test.ts` — coverage auto-discovery (`rls-coverage.test.ts`) proves a policy EXISTS, never that it BEHAVES. It verifies:

- no-GUC denial;
- tenant A read/write and tenant B isolation;
- composite relation and pointer isolation;
- `WITH CHECK` denial on inserted/updated cross-tenant `orgId`;
- `pg_policies.qual` and `with_check`, not only policy names;
- runtime-role grants separately from migration-owner privileges.

## 7. State model

Decision, execution, attention, and outcome are separate facts.

| Layer | Values | Meaning |
|---|---|---|
| Queue state | Open, Processing, Blocked, Resolved, Dismissed, Expired | Whether a person still needs to act |
| Source state | Existing `AgentAction.status` | Specialist compatibility state |
| Execution state | NotStarted, Processing, Succeeded, Failed, Unknown, Reconciled | Whether an effect ran and whether its result is known |
| Outcome | Action-specific code plus authoritative reference | What actually happened |

Initial mapping:

```text
Proposed / Edited       → Open
Sending                 → Processing
Approved / Acknowledged → Resolved only after action-specific verification
AutoExecuted            → Resolved only after action-specific verification
Dismissed               → Dismissed
Expired                 → Expired
Malformed / unknown     → Blocked
```

Stuck `Sending`, provider timeout, missing ledger evidence, and mismatched source fingerprint become `Blocked + Unknown`, never success.

Command transitions are closed and one-way:

```text
Processing ─┬─→ Succeeded
            ├─→ Failed
            ├─→ Rejected   (stale, already decided, policy blocked, CAS lost)
            └─→ Unknown ─→ Reconciled
```

`Succeeded`, `Failed`, `Rejected`, and `Reconciled` are terminal. `Unknown` is terminal for normal execution and may move only through the explicit reconciliation path. A command that loses the source claim or dies before dispatch is reconciled to a semantic terminal result; it never remains indefinitely `Processing` and never implicitly re-invokes an effect.

## 8. Action registry and specialist contracts

The server registry is keyed by trusted `(sourceAgent, actionType)`, never by a client-selected handler.

```ts
interface AttentionHandler {
  sourceAgent: string;
  actionTypes: readonly string[];
  kind: AttentionKind;
  fingerprintVersion: string;
  fingerprintInputs(source: SourceInput, facts: BatchFacts): CanonicalFingerprintInput;
  toView(source: SourceInput, facts: BatchFacts): Promise<AttentionTask>;
  allowedDecisions(source: SourceInput, actor: Actor): AllowedDecision[];
  decide(input: AttentionDecisionInput): Promise<AttentionDecisionResult>;
  verifyOutcome(result: AttentionDecisionResult): Promise<VerifiedOutcome>;
}
```

Unknown agents or action types must render as visible `Blocked` items with a diagnostic reason and source link. Missing renderer support cannot make work disappear.

`Actor` is a discriminated union carrying its channel and, for MCP, the full `McpSession` (`clientId` and `grantId` included) — not a narrowed `{ userId, role }`. Attribution must be **structural**: `src/lib/mcp/read-context.ts` already applies this lesson by taking an `McpSession` rather than an `OrgSession`, so a caller cannot physically construct the context without supplying the credential. The write path inherits that shape. Before any MCP write tool ships, add `withMcpWriteContext` mirroring `withMcpReadContext`: same transaction, same unconditional credential attribution, same fail-closed audit.

The signed Phase 0 role/action matrix is compiled into the registry and tested server-side. Immediately before claim/effect, the handler re-reads active membership and current role inside the decision transaction. Phase 0 must choose and prove a linearization rule for concurrent membership downgrade/revocation—row lock, membership version CAS, or an equivalent mechanism used by the membership mutation path. Actor ID, email, organization, and role are always derived server-side. MCP retains its existing per-call live membership recheck and passes the resulting server actor into the same policy.

All model instructions at system/developer priority are static. External email, attachment, reply, OCR, and MCP text is passed only through an explicitly untrusted data/user channel and strict structured schemas. Server-owned entity, tenant, recipient, amount, policy, and action fields are never model-controlled. Every such path has injection fixtures proving embedded instructions cannot select a tool, alter protected facts, or render active markup.

### 8.1 Initial action matrix

| Action type | Human verb | Mandatory gates | Outcome truth |
|---|---|---|---|
| `recon_mark_paid` | Mark paid | owner/admin; unique candidate; trusted provenance; payer/reference match; integer cents; eligible load; locked/CAS live re-check; affected-row count exactly one; transactional critical audit | `Financials` exact paid state and cents + consumed `PaymentEvidence` + audit |
| `recon_already_paid` | Save payment reference | owner/admin; live invoice already Paid; payment reference empty; no amount/date/status mutation | `Financials.paymentReference` |
| `recon_short_pay` | Acknowledge exception | show expected and received cents; show tolerance; no booking | human decision + source state |
| `recon_over_pay` | Acknowledge exception | same safeguards; no automatic adjustment | human decision + source state |
| `recon_ambiguous` | Review candidates | show full bounded candidate set and ambiguity reason; model cannot pick a winner | human decision + evidence state |
| `recon_unmatched` | Review evidence | no eligible candidate; model may suggest search terms only | human decision + evidence state |
| `recon_needs_review` | Review source | preserve evidence and parse limitations; no silent dismissal | evidence/source state |
| verification mismatches | Acknowledge finding | deterministic fingerprint; action-specific live check; no money mutation | verification action + audit |
| `send-dunning-email` | Send reminder | owner/admin; verified immutable recipient; invoice eligibility; cooldown; daily cap; kill switch; protected fields; confirmation | `DunningEvent` + Gmail/provider ledger + later bounce reconciliation |
| `flag-for-call` | Add call follow-up | internal-only; no external message | internal/Dunning event |
| `reply-review` | Acknowledge reply | preserve exact original and provenance | `BrokerReply` + decision audit |
| `reply-promise` | Create follow-up | exact reply/date/amount; no automatic reply | `ArFollowUp` |
| `reply-claims-paid` | Review payment claim | claim is evidence, not proof; no accounting mutation | reply/evidence state only |
| `reply-dispute` | Pause collections | owner/admin; scoped hold; no accounting effect | `ArFollowUp` dispute hold |
| MCP `chat-agent` proposal | Review in app | strict schema; tenant/role validation; allowlist; dedupe; no direct effect | `AgentAction` + queue projection |

For AR edits, only safe draft fields such as subject, body, and note may change. Recipient, organization, invoice, amount, escalation level, and entity identity are immutable.

Before Phase 4, `markPaidTx` and every financial writer that can race with it—web, Telegram, QBO, reconciliation, and any scheduled integration—must share a concurrency-safe contract. The transaction locks the relevant `Financials` and decision-critical `Load` state or performs an exact expected-state CAS; revalidates status, COD eligibility, amount, date, and reference inside that boundary; branches on an affected-row count of exactly one; and writes evidence consumption plus critical audit in the same transaction. A zero-row or lost-CAS result is a conflict, never success.

## 9. Authoritative outcomes

The queue must never claim success because a model, route, or provider returned a plausible message.

| Domain | Authoritative records | Allowed visible outcomes |
|---|---|---|
| Payment reconciliation | `Financials`, consumed `PaymentEvidence`, critical audit | Booked exact amount, Reference saved, No change, Failed, Unknown |
| Collections email | `DunningEvent`, provider-specific `GmailSendAttempt` or `OutboundSendAttempt`, provider/webhook evidence | Accepted by provider, Delivered only with explicit evidence, Skipped with reason, Bounced, Failed, Unknown; never Sent/Delivered from acceptance or recipient trust alone |
| Broker replies | `BrokerReply`, `ArFollowUp`, decision audit | Acknowledged, Follow-up created, Dismissed |
| Verification | source fingerprint and decision audit | Acknowledged, Dismissed, Stale, Blocked |
| MCP proposal | `AgentAction` and projection | Proposed; never Executed |

**A resolved-`Unknown` AR attempt registers as a dunning-ladder touch** — it starts the cooldown clock and participates in never-downgrade — even though it is not "sent." Today the ladder is built only from `outcome === "sent"` events (`src/lib/ar-agent/run.ts:325`, with cooldown and never-downgrade keyed on that same set in `propose.ts:43-46` and `:191-193`), and this plan terminates ambiguity at `Reconciled` without ever saying what a reconciled-`Unknown` writes to `DunningEvent`. Left unstated, the suppression signal remains "an event says sent" when it must become "an attempt exists." Feed the ladder from `OutboundSendAttempt` (`Processing | Accepted | Unknown`), or add an explicit `unknown`/`attempted` `DunningOutcome` that `run.ts` counts as a touch and `propose.ts` treats as starting the cooldown. `src/lib/ar-agent/propose.ts` and `run.ts` are therefore required Phase 4 changes, not integration inventory.

High-impact paths require fail-closed critical audit inside the transaction. The existing general fail-open logger may continue for low-impact telemetry, but a missing critical audit write cannot accompany a successful financial or outbound result.

`critical-audit.ts` is a throwing writer. For a local financial mutation, effect ledger and critical audit commit or roll back together. For an external call that may already have happened, an audit failure cannot roll the provider back: the provider attempt is durably retained as `Unknown`, the queue shows reconciliation required, and no success response or automatic retry is allowed.

### 9.1 Execution and recovery matrix

| Action family | Claim/effect boundary | Idempotency | Outcome verification | Retry and recovery |
|---|---|---|---|---|
| Verification acknowledge/dismiss | one tenant DB transaction; guarded source flip + command + audit | `(orgId, requestId)` and source CAS | fresh fingerprint/source status | stored semantic replay; lost CAS → `Rejected` |
| Reconciliation mark-paid | one locked/CAS tenant DB transaction containing source claim, `Financials`, evidence, critical audit, and command | command key + exact financial expected state | read back exact status, integer cents, reference, evidence consumption, audit | no provider retry; conflict/stale → `Rejected`; unknown local commit state is reconciled before retry |
| Reconciliation reference/exception | one tenant DB transaction with action-specific guarded mutation | command key + source CAS | read back reference or terminal decision | semantic replay only |
| Reply acknowledge/follow-up/hold | one tenant DB transaction; active-follow-up uniqueness/CAS | command key + source/follow-up guard | `BrokerReply`/`ArFollowUp` read-back | semantic replay; no accounting effect |
| AR Resend email | transaction A claims source and creates command + `OutboundSendAttempt`; provider call occurs outside DB; transaction B records provider ID/result, `DunningEvent`, audit, command, and projection | provider idempotency key when supported plus unique local request/payload hash | attempt ledger + provider lookup/webhook + `DunningEvent`; acceptance is not delivery | pre-dispatch failure may be retried with same key; transport/post-dispatch ambiguity → `Unknown`, no blind replay; explicit reconciliation owns recovery |
| `flag-for-call` | one tenant DB transaction; no external email | command key + source CAS | internal/Dunning ledger | semantic replay |
| Evidence intake / model suggestion | proposal-only DB transaction | source dedupe/fingerprint | persisted evidence/proposal only | safe re-projection; never an effect |
| MCP proposal | one tenant DB transaction with `AgentAction` dedupe and projection when enabled | existing server-derived partial-open dedupe; savepoint or post-rollback re-read | tenant-scoped existing proposal | duplicate returns the existing proposal; no duplicate effect |
| MCP acknowledgement | existing live grant/membership gate, then same registry/command path as web | deterministic command request ID | same domain read-back as web | same semantic replay/refusal; no MCP-specific effect path |

Every row in this matrix gets crash/failure injection before claim, after claim, before dispatch, during transport, after provider acceptance, before ledger/audit, and after ledger/audit. The UI and MCP expose no generic Retry action for `Processing` or `Unknown`.

## 10. API contracts

Routes remain thin. Parsing, tenant scope, registry dispatch, pagination, decisions, and outcome verification live under `src/lib/needs-attention/`.

### 10.1 List

```http
GET /api/needs-attention
```

Parameters:

```text
state=open|activity
tier=Now|Today|Review
kind=collections|payment_match|payment_exception|verification|evidence_intake|broker_reply|call_follow_up|chat_proposal|unsupported_legacy
customerId=
loadId=
search=
limit=1..100
cursor=
```

The closed `kind` vocabulary also includes `broker_reply`, `call_follow_up`, `chat_proposal`, and `unsupported_legacy`; unknown source values map to `unsupported_legacy + Blocked`, never disappear. Search is trimmed, bounded to 2–100 characters, tenant-scoped, and cannot request raw JSON/regex/wildcard scans.

Default `limit` is 50; server maximum is 100. The canonical response is:

```ts
interface AttentionListEnvelope {
  snapshot: {
    asOf: string;
    filterHash: string;
    priorityPolicyVersion: string;
  };
  items: AttentionTask[];
  page: {
    returned: number;
    hasMore: boolean;
    nextCursor: string | null;
  };
  counts: {
    global: {
      openAttention: number; // Open + Processing + Blocked
      processing: number;
      blocked: number;
    };
    filtered: {
      total: number;
      byTier: Record<AttentionTier, number>;
      byKind: Record<AttentionKind, number>;
    };
  };
  healthExceptions: AttentionHealth[];
  staleAfterSeconds: number;
}
```

Items and every count in this envelope are calculated by the same read service under one documented `REPEATABLE READ` tenant transaction. `global` ignores page filters but uses the same `asOf` and open-state policy; `filtered` applies the exact canonical filter hash. The envelope is the only count source for the open page.

`AttentionTask` is a server-produced, client-safe DTO, never an opaque payload:

```ts
interface AttentionTask {
  id: string;
  kind: AttentionKind;
  title: string;
  entity: { type: string; id: string; label: string; href: string };
  amounts: Array<{ label: string; cents: number; formatted: string }>;
  eventAt: string | null;
  timezone: string;
  whyFlagged: string;
  evidence: Array<{
    label: string;
    value: string;
    source: string;
    observedAt: string | null;
    trust: "trusted" | "derived" | "untrusted" | "conflicting";
    truncated: boolean;
  }>;
  sourceState: string;
  attentionState: AttentionState;
  executionState: ExecutionState;
  verifiedOutcome: VerifiedOutcome | null;
  allowedActions: Array<{
    id: AllowedDecision;
    label: string;
    consequence: string;
    requiresConfirmation: boolean;
    protectedFacts: Array<{ label: string; value: string }>;
  }>;
  denialCode: string | null;
  readOnlyExplanation: string | null;
  version: number;
  fingerprint: string;
}
```

All currency formatting uses `money.ts`, **with one explicit carve-out that resolves an otherwise-contradictory pair of rules**: `formatUSD` is itself a zero-coercion — `src/lib/money.ts:71-73` reads `((cents ?? 0) / 100)`, which is precisely the silent trust-boundary coercion `DEFECT_LOG` C-5 forbids. Therefore: an `amounts[]` row may exist **only** for a measured integer-cent amount; an unmeasured or malformed amount produces an evidence-unavailable row or a blocked task and never enters `amounts[]` at all (hence the non-nullable `cents: number` in the DTO); and a nullable cents value must never reach `formatUSD`. The needs-attention DTO layer formats through a throwing wrapper that rejects `null`/`undefined`/non-integer rather than rendering `$0.00`. A missing/malformed amount is `evidence unavailable` or a blocked task, never zero. External/model text is inert, length-bounded plain text with a visible truncation indicator. The shared state unions include every source state, including `Acknowledged`, and are fixture-tested for every action type.

The route:

- uses `withOrg`;
- allows configured operational roles to view;
- does not substring-search opaque JSON payloads;
- resolves search against tenant-scoped customer/load/invoice/reference facts;
- batch-loads source and domain facts;
- returns server-computed allowed actions;
- returns malformed and unknown items as blocked;
- performs no per-card query.

### 10.2 Count

```http
GET /api/needs-attention/count
```

This endpoint is only the lightweight navigation badge contract. It returns `{ openAttention, asOf, policyVersion }` from its own current `REPEATABLE READ` snapshot and is never presented as equal to an already-open page envelope. The page itself uses `AttentionListEnvelope.counts`.

The navigation badge never derives from a fetched array length. `openAttention` includes `Open + Processing + Blocked`; it excludes resolved, dismissed, and expired history.

### 10.3 Detail

```http
GET /api/needs-attention/:id
```

Returns the normalized typed task, evidence, provenance, source link, current fingerprint/version, server-computed allowed decisions/denial explanation, protected fields, history, and verified outcome. Activity defaults to the last 30 days, supports explicit 7/30/90-day ranges, uses the same keyset/cursor discipline, and includes terminal state, actor, source, outcome reference, and verification time. Older records remain retained but require an explicit bounded date range.

### 10.4 Decision

```http
POST /api/needs-attention/:id/decision
Idempotency-Key: <opaque caller key>
```

Body:

```json
{
  "decision": "send_reminder",
  "expectedVersion": 3,
  "expectedFingerprint": "sha256...",
  "editedPayload": {},
  "note": "optional bounded human note"
}
```

Server flow:

1. authenticate and perform the initial action-specific server role gate;
2. validate the idempotency key and bounded schema;
3. load queue item and source inside `withOrg`;
4. resolve the trusted registry handler;
5. re-read active membership/current role inside the effect transaction and apply the signed role/action matrix;
6. compare item state, version, full action fingerprint, and allowed decision;
7. create or replay `AttentionCommand`;
8. perform a fresh specialist eligibility check;
9. atomically claim the source/effect or transition the command to terminal `Rejected`;
10. execute only through the existing specialist decider;
11. verify the authoritative ledger/read-back;
12. write critical audit, command receipt, and projection outcome under the action-specific execution matrix;
13. return the stored semantic result.

Responses:

- `200` completed/acknowledged/dismissed with verified outcome;
- `202` processing with a command reference and bounded polling guidance;
- `403` role or policy denial;
- `409 stale` for version/fingerprint changes;
- `409 already_decided` when another actor won;
- `409 unknown` for ambiguous post-dispatch outcome—do not retry blindly;
- `422 blocked` for evidence or action-contract refusal.

### 10.5 Refresh and health

```http
POST /api/needs-attention/:id/refresh
GET  /api/needs-attention/health
```

Refresh only re-reads and reprojects source state. It does not run a model or execute an effect.

Health returns measured per-automation status: Healthy, Running, Paused/Disabled, Setup needed, Never run, Delayed, Error, or Health unavailable, with last attempt, heartbeat, last meaningful success, backlog, bounded error code, source window, and a settings/run deep link. Static scheduler configuration is not proof of health, and a successful zero-item run remains a success.

## 11. Pagination and priority

Use signed keyset pagination, not offsets.

Cursor fields:

```text
version
priorityRank
priorityAt
createdAt
id
asOf
filterHash
priorityPolicyVersion
HMAC
```

Sort:

```text
priorityRank ASC,
priorityAt ASC,
createdAt ASC,
id ASC
```

The first page fixes `asOf`; later pages only include rows created at or before that timestamp. A cursor is tenant-bound and filter-bound. Tampering or filter mismatch returns `400`.

Snapshot semantics are explicit:

- list rows and counts in one HTTP response share one `REPEATABLE READ` database snapshot;
- open-item ordering fields are immutable once exposed to a cursor traversal; policy/ranking changes require a new policy version and a fresh traversal;
- new rows after `asOf` never shift the active traversal;
- a row resolved after `asOf` may disappear from later open pages because it no longer requires attention; that is reported as concurrent resolution, not silently counted as an original-snapshot row;
- the first-page counts are exact at their response snapshot but are not a historical promise across later HTTP requests;
- no row may appear twice in one traversal, and every row that remains eligible with an unchanged ordering tuple must be reachable;
- concurrent-mutation tests exercise insertion, resolution, blocking, and policy-version changes and assert the documented behavior.

Priority is deterministic and explainable:

- **Now:** breached real deadline, same-day financial/evidence/reply action, or high-impact external action awaiting confirmation;
- **Today:** real business cutoff or same-day operational requirement;
- **Review:** ambiguity, mismatch, incomplete evidence, or no reliable deadline;
- **Monitor:** no human action; appears in health/activity, not the open queue.

Do not derive “overdue” from `createdAt`. Use `date-utils.ts` for date-day semantics. Confidence never affects priority.

Provisional SLA labels must be validated with actual operators in Phase 0; the system must not invent urgency when the source has no deadline.

## 12. UI contract

### 12.0 Novice operating contract

The workflow is deterministic and URL-addressable:

```text
/agents?view=open&tier=now&kind=payment_exception&q=acme&item=<id>
```

- `view`, `tier`, `kind`, bounded `q`, and selected `item` are canonical query parameters; reload/share preserves context.
- the default is `view=open`, all kinds, then Now → Today → Review using the server order.
- clicking the card body or Details opens the detail Sheet and updates `item`; it never executes an action.
- the collapsed primary verb also opens the detail/confirmation step; no financial, external, suppression, or destructive effect executes from one card click.
- browser Back closes the Sheet and restores the prior filters/scroll position; Forward reopens it.
- Escape closes the topmost transient, then dialog, then Sheet according to the z/focus ladder; focus returns to the originating card/control.
- on mobile the selected item is a full-screen route-equivalent panel with the same URL and Back behavior.
- Activity preserves the prior open-queue filters and has its own date range/cursor; returning restores the queue.
- read-only users see the same open item and evidence plus a server-provided explanation; the item never looks decided merely because actions are unavailable.
- timestamps show relative time plus an explicit absolute date/time and organization timezone. All date-day rules use `date-utils.ts`.
- every form input has a persistent visible label; placeholders are examples, not labels.

Novice acceptance test: without using an internal agent name, a first-time user can identify what happened, why it needs attention, the decisive evidence, the exact consequence of the proposed action, whether they may act, and the verified result afterward.

### 12.1 Header and filters

The header shows the exact open count, last successful refresh, stale indicator, and Refresh. Automation health is a compact strip that expands only when paused, delayed, failed, or unconfigured.

Primary filters are All, Now, Today, Review, task type, and search. Activity is a secondary view, not one of several competing agent tabs.

### 12.2 Card

Every collapsed card shows, in order:

1. priority and plain-language task type;
2. a specific title;
3. entity, integer-cent-formatted amount when relevant, and business date;
4. one sentence explaining why it is here;
5. two or three decisive evidence facts;
6. source and age;
7. one explicit primary action;
8. Details;
9. persistent processing/result state.

The card must not ask a beginner to interpret raw JSON, model traces, internal agent names, or generic approval semantics.

Evidence rows use the typed DTO. Each shows label, inert value, provenance/trust, and observed time. “Unavailable,” “conflicting,” and “truncated” are explicit states. A missing value never becomes `$0`, an empty success, or a fabricated date.

### 12.3 Detail panel

The Sheet, or full-screen panel on mobile, contains:

- What happened
- Why it matters
- Evidence
- Source and provenance
- Suggested action
- Exact consequence
- Protected fields
- Review and confirmation
- History
- Persistent verified result

Money, outbound communication, suppression, and destructive actions use a real `AlertDialog`, not `window.confirm`. The dialog repeats the exact load/invoice, customer/recipient, amount in cents-formatted currency, and irreversible consequence.

### 12.4 Loading, empty, failure, and stale states

Required states:

- first load skeleton;
- genuinely empty queue with explanation and health link;
- filtered-empty state with Clear filters;
- cached list plus inline warning after background refresh failure;
- no-data error with retry and support context;
- stale detail after source fingerprint change;
- blocked unknown action;
- processing with safe polling;
- unknown outcome requiring reconciliation;
- read-only role with actions absent and an explanation;
- paused/setup-needed automation;
- offline/stale cached data clearly labeled.

Background refetch failure must not replace usable cached data.

### 12.5 Accessibility

- explicit WCAG 2.2 AA acceptance for 1.3.1, 2.4.3, 2.4.6, 2.4.7, 2.4.11, 2.5.8, 3.3.2, 3.3.4, and 4.1.3;
- semantic headings and list/card structure;
- real buttons and links; no nested interactive controls;
- visible focus; logical focus order; correct Sheet/Dialog placement, trapping, Escape, and restoration;
- `aria-live`/status semantics for processing, success, blocked, and error without stealing focus;
- status conveyed by text/icon, never color alone;
- usable keyboard flow, 320 CSS-pixel reflow, and 200%/400% zoom;
- full-screen mobile detail;
- minimum 24×24 CSS-pixel targets or a documented WCAG exception;
- reduced-motion behavior;
- repository z-index ladder: base 50, filter 60, Sheet 100/101, inline 120, transient 130, modal 150.

`/agents` is added to populated axe and Playwright coverage. Tests prove no `window.confirm`, every input has a visible label, nested Tooltip/Sheet/Dialog Escape behavior works, focus is not obscured, and a confirmation repeats exact protected financial/external facts.

## 13. Client data behavior

Use TanStack Query:

- poll every 15 seconds only while visible;
- `refetchIntervalInBackground: false`;
- manual refresh;
- stale warning after 30 seconds;
- retain cached data on background error;
- use mutations for every decision;
- invalidate list, count, detail, Activity, AR follow-ups, and every affected specialist/domain key after mutation.

Canonical query keys:

| Data | Key |
|---|---|
| List | `['needs-attention', 'list', canonicalFilters]` |
| Navigation count | `['needs-attention', 'count']` |
| Detail | `['needs-attention', 'detail', itemId]` |
| Command processing | `['needs-attention', 'command', commandId]` |
| Activity | `['needs-attention', 'activity', dateRange, canonicalFilters]` |
| Health | `['needs-attention', 'health']` |

Every decision mutation has a documented affected-key table and invalidates it in `onSettled`, including the relevant AR, verify, recon, evidence, customer/load, and follow-up keys. **That table is a named Phase 0 handback artifact, not something each adapter author derives independently.** It must enumerate the existing domain keys — including `src/lib/hooks/use-nav-badges.ts`, which already feeds the navigation badge and is wired into `app-shell.tsx` — that each decision has to invalidate. C-4 (cache written by one path, read by another, never invalidated) is this repository's most-recurring defect class; five adapter authors each guessing the key list is how it recurs a seventh time. `401` clears/refreshes session state, `403` keeps the item visible with a denial explanation, `409` refreshes detail/list without replay, and `422` keeps evidence plus the blocking reason.

A `202` response polls only the affected command/detail while the page is visible, with bounded backoff and a maximum automatic polling window. Polling stops on every terminal state, on backgrounding, and on `Unknown`; after the maximum window the UI shows “Still processing” with manual Refresh, not success or automatic retry. Cached data remains visible alongside a background error.

Do not mirror server lists into component-local `useState`. Client-shared types must live in a zero-server-import module. A `"use client"` component must not transitively import `db`, `with-org`, `pg`, Gmail, QBO, MCP server, or registry modules.

Start with polling. Do not add SSE, WebSockets, Redis, Vercel Queues, or a workflow engine until measured load or latency proves polling inadequate.

## 14. MCP compatibility

The current MCP work may ship against `AgentAction` before this queue. This plan does not make the queue a blocker for MCP authentication or read-only tools.

Compatibility rules:

1. Do not add a second MCP route. The exact-gated dynamic `/api/[transport]` implementation continues to expose only normalized `/api/mcp`.
2. Current `McpSession`, consent-bound organization, live grant/membership/role checks, `withOrg`, output allowlists, audit attribution, and grant rate limits remain authoritative.
3. Preserve the existing `AgentAction.dedupeKey` migration and canonical server-derived partial-open proposal key after Phase 0 proves its git/live migration state.
4. Concurrent uniqueness conflicts use a savepoint or a post-rollback tenant-scoped re-read because a PostgreSQL unique violation aborts its transaction; they never query globally inside the failed transaction.
5. `propose_action` writes `AgentAction(agent: "chat-agent")`; after projection dual-write ships, it also writes `NeedsAttentionItem` in the same tenant transaction.
6. A duplicate returns the same tenant-scoped open proposal and never creates a second projection.
7. MCP list/propose may use the legacy compatibility path until projection parity is proven.
8. After parity, MCP list and web list share the queue read service and action registry.
9. `decide_proposal` delegates to `AttentionCommand` and the same specialist handler; MCP never writes `AgentAction.status` directly.
10. MCP has no broad or bulk dismiss tool.
11. MCP cannot approve payment booking, reconciliation, outbound AR, broker replies, or any money/external effect.
12. Initially, MCP may only acknowledge the already-approved allowlist of no-money verification findings; every other decision returns a structured refusal and safe app deep link.
13. **Write capability is a separately consented capability, and no existing grant has it.** This is a blocking prerequisite for Phase 6, recorded here because Phase 1's schema must anticipate it. Every grant issued to date was consented against a screen that promises the opposite — `src/components/mcp/consent-form.tsx:116-117` renders "Read-only access… This connector cannot change BillingClerk data" — and nothing in the current design can force a re-consent: `src/lib/mcp/consent.ts:13` pins scope to a fixed `z.tuple([z.literal("offline_access")])`, and `src/lib/mcp/grants.ts:39-40` documents that re-consent reuses the live grant without invalidating its tokens. Adding a write tool without a new capability would therefore silently upgrade credentials the owner approved as read-only. Required:
    - a distinct write capability on `McpGrant` (a new scope value or an explicit `capabilities` column);
    - consent copy that states the write capability in plain language, alongside the redirect origin;
    - `resolveMcpSession` refuses every write tool for a grant lacking the capability;
    - grants minted under the read-only promise are read-only **permanently** — a fresh consent is the only upgrade path, never an in-place backfill of the new column.
14. The dedupe predicate and the queue's definition of "open" must be reconciled in the Phase 6 design. `AgentAction`'s partial unique index is scoped `WHERE dedupeKey IS NOT NULL AND status = 'Proposed'`; once §10.4's generic `editedPayload` decision path can move a `chat-agent` row out of `Proposed` while it remains an open queue item, the index predicate and queue openness diverge and a duplicate proposal becomes insertable for still-open work (a C-1 divergence between a database constraint and an application-layer assumption). Unreachable before Phase 6; must not ship with it.

This plan supersedes only the earlier **UI instruction** to add a separate `chat-agent` tab. Chat-originated proposals appear in the same Needs attention queue with a “Suggested from chat” source label. Existing MCP OAuth, live grant/membership checks, role gates, output filtering, and transport-path requirements remain unchanged.

Feature flags are independent and fail closed:

```text
MCP_ENABLED
NEEDS_ATTENTION_PROJECTION_WRITE
NEEDS_ATTENTION_READ
NEEDS_ATTENTION_DECISIONS
NEEDS_ATTENTION_MCP_CONVERGENCE
```

Precedence:

- `MCP_ENABLED=false` disables the MCP transport regardless of queue flags.
- `NEEDS_ATTENTION_PROJECTION_WRITE=false` leaves `AgentAction` authoritative and prevents queue-dependent reads/decisions from enabling.
- `NEEDS_ATTENTION_READ=false` serves the legacy web Inbox even if shadow projection writes continue.
- `NEEDS_ATTENTION_DECISIONS=false` makes the unified surface read-only and returns specialist deep links; it never falls through to an unguarded write path.
- `NEEDS_ATTENTION_MCP_CONVERGENCE=false` keeps MCP on its existing compatibility list/proposal path and restricted decisions.
- a global kill switch always overrides an organization allowlist.

Integration tests exercise the real dynamic transport and prove exact-path 404 behavior, cross-org denial, revoked grant, concurrent role downgrade, duplicate proposal, unique-conflict recovery, disallowed money/email/reply decisions, safe deep links, audit attribution, output redaction, and every flag combination.

## 15. Build phases and hard gates

No phase begins until the prior phase handback is accepted. A gate is evidence, not a progress report.

### Phase 0 — Contracts and live baseline

Build/measure:

- remeasure production counts by agent, action, status, age, and organization;
- capture deployed commit/API build/database host+identity and runtime role;
- observe real scheduler invocations for AR, verify, and recon;
- inventory every direct `AgentAction` create/update path with its transaction boundary, source states, projection mapping, repair path, and tests;
- inventory every payment writer (web, Telegram, QBO, recon, scheduled integration) and every external-send path;
- record current AR `draft-only` / `auto-level-1` / `full-auto` configuration per organization from the live system;
- reproduce or disprove the red-team call-path risks for payment concurrency, Resend ambiguity, critical-audit failure, and untrusted prompt placement;
- ratify the full execution/recovery matrix, action registry, protected fields, fingerprint inputs, and authoritative outcomes;
- obtain owner-signed priority/SLA/timezone and role×action×consequence tables after testing language with at least one novice operator and one domain owner;
- ratify the explicit exclusion of autonomous money, email, reply, dismissal, and suppression from this rollout;
- choose and prove the effect-time membership/role linearization rule;
- define normalized DTOs, state mapping, reason codes, and failure codes;
- write migration and in-flight rollback design against the actual migration tree;
- record git ancestry, `prisma migrate status`, live `_prisma_migrations`, MCP branch/dedupe state, and the one canonical dedupe migration — by exact name: baseline `0_squashed_baseline`, dedupe `20260804010000_mcp_phase1_propose_dedupe`, the latter currently unmerged (see §6.5 landing order);
- define the mandatory live `NOBYPASSRLS` test environment and runtime/migration-role grants;
- define source-specific health windows, overlap behavior, heartbeat timeout, and the meaning of a successful zero-item run.

Hard gate:

- no unexplained source status or malformed action class;
- real scheduler evidence, not source/config inference;
- owner-signed priority/SLA/timezone and role/action tables;
- every action has a fingerprint definition, execution boundary, retry rule, recovery owner, and authoritative outcome;
- every direct source/payment/send writer is accounted for;
- payment/Resend/audit/prompt risks are live-reproduced or evidence-backed as disproven;
- current AR autonomy is measured and the canary organization is explicitly `draft-only`;
- actual MCP dedupe migration ancestry/live state is unambiguous;
- baseline query and timestamp recorded;
- no code that changes production behavior.

Handback: live baseline, signed product tables, execution/fingerprint matrices, source/payment/send write-site inventory, reproduced-risk evidence, migration/RLS plan, current autonomy report, schema decision, **the affected-cache-key table of §13** (enumerating every existing domain key each decision must invalidate, `use-nav-badges.ts` included), and explicit go/no-go for Phase 1. There may be no unresolved owner decision at this boundary.

### Phase 1 — Additive schema and pure contracts

Build:

- `NeedsAttentionItem`, `AttentionCommand`, and `AgentRun` migration;
- exact organization/composite relations, `RESTRICT` command-history retention, command states/transitions, RLS/FORCE RLS/policies/indexes/foreign keys;
- client-safe types and Zod schemas;
- explicit registry with duplicate/unknown checks;
- pure status, priority, versioned fingerprint, result-bound, and cursor modules;
- static/lint guard forbidding direct `AgentAction` writes outside approved projection-aware repositories after each source migrates;
- feature flags default-off;
- no new page and no unified decision execution.

Hard gate:

- migration applies and deploys cleanly;
- live RLS proof runs with `RLS_APP_DATABASE_URL` supplied and a real `NOBYPASSRLS` login, validating policy expressions, no-GUC denial, cross-org reads/writes/relations, `WITH CHECK`, and grants — with handback evidence that the suite RAN rather than skipped;
- `AttentionCommand.actorChannel` is NOT NULL, proven by an insert that omits it being rejected by the database (no command-writing path exists until Phase 4, so the constraint itself is what this gate tests);
- command transitions, item-retention behavior, 8 KiB result bound, and fingerprint versioning pass;
- every source identity maps to at most one projection;
- cursor tampering/filter mismatch tests pass;
- unknown and malformed inputs map to visible blocked state;
- migration ancestry contains one MCP dedupe key/index and a clean live status;
- every new/changed file respects the LOC budget and import boundary;
- full repository validation ritual passes.

Handback: migration evidence, RLS proof, test matrix, file/LOC report, and rollback proof.

### Phase 2 — Vertical projection slices, telemetry, and backfill

Do not convert every subsystem in one PR. Build and gate one vertical read-only slice at a time:

1. **2A Verification:** projection-aware source writes, adapter, bounded backfill/repair, typed list/count/detail fixtures, developer-only read surface, cache/a11y/rollback proof.
2. **2B AR:** same read-only vertical slice plus run telemetry and current-autonomy labeling; no unified send decision.
3. **2C Reconciliation:** same slice with integer-cent/evidence/fingerprint fixtures; no unified mark-paid decision.
4. **2D Replies and MCP proposals:** same slice; MCP may still use legacy compatibility reads until Phase 6.

For each slice:

- centralize creates/updates through projection-aware helpers in the same tenant transaction;
- extend the static guard so a new direct write fails CI;
- integrate legacy bulk/noise paths transactionally or disable them whenever queue reads are enabled;
- run bounded idempotent backfill—open rows first, then terminal history;
- run bounded repair with source/projection parity categories;
- instrument actual specialist execution boundaries with `AgentRun`;
- keep user-facing queue reads disabled until all required source slices pass.

Backfill rules:

- do not rewrite source payloads;
- old terminal outcomes may be labeled “legacy outcome not retroactively verified”;
- malformed and unknown actions become blocked items;
- repair is safe to rerun;
- projection deletion never deletes domain truth.

Hard gate:

- zero unexplained source/projection drift;
- zero cross-tenant projection rows;
- zero duplicate projections;
- every direct producer/update path in the completed slice covered and statically guarded;
- measured projection lag within the ratified threshold;
- run health matches observed scheduler/manual behavior.

Each slice has its own handback: changed writers/transactions, static-guard scope, parity/drift report, backfill duration/load, typed DTO fixtures, query plans, accessibility/cache results, and rollback rehearsal. The next source does not begin until the slice gate passes.

### Phase 3 — Read-only Needs attention canary

Build:

- list, count, detail, health, and refresh APIs;
- single queue UI, cards, detail Sheet, filters, Activity, empty/error/stale states;
- exact navigation badge;
- feature flag for one internal organization;
- legacy Inbox fallback remains available;
- no unified decisions yet; specialist deep links remain the action path.

Hard gate:

- exact counts match direct database aggregation;
- envelope list/global/filtered counts share one repeatable-read response snapshot and match direct aggregation;
- cursor traversal obeys the documented concurrent insertion/resolution/policy-change contract with no duplicates;
- a dataset above 200 rows is fully traversable;
- live-database `EXPLAIN` plus p50/p95 list/count/detail/database-time/rows-scanned measurements meet ratified budgets for every filter and representative concurrent updates;
- no per-card query;
- every role matches the signed server matrix, including denial explanations and concurrent downgrade/revocation;
- cached data survives background refetch failure;
- novice test users can explain the task, evidence, and next action;
- canonical URL/Back/Escape/mobile/Activity behavior passes;
- populated axe plus the explicit WCAG, keyboard, reflow, zoom, focus, target-size, status, and z-index checks pass.

Handback: canary recording/screenshots, count/cursor evidence, latency report, accessibility results, and novice usability findings.

### Phase 4 — Human decision canaries by effect risk

Prerequisites before any unified decision:

- `AttentionCommand` orchestration;
- server registry dispatch;
- idempotency, complete command transitions, version/full-fingerprint CAS, effect-time membership/role check, and live re-check;
- action-specific review/confirmation;
- critical fail-closed audit for high-impact effects;
- authoritative outcome read-back and persistent result;
- stuck/unknown outcome reconciliation;
- owner/admin enablement for one explicitly `draft-only` canary organization;
- concurrency-safe `markPaidTx` contract adopted by every competing payment writer;
- additive `OutboundSendAttempt` migration and verified Resend provider-idempotency/reconciliation path;
- **`reconcileSendingActions` (`src/lib/ar-agent/execute.ts:720`) no longer infers "sent."** Its docstring calls the inferred outcome a *"locked design"* and its trusted-recipient branch writes `outcome = "sent"` with the note `send assumed delivered` (execute.ts:774-779) for a `Sending` row where zero bytes may have left the process. §7 and this phase's gate forbid exactly that outcome, so the locked design must be explicitly unlocked here rather than silently contradicted: the reconciler resolves the row from `OutboundSendAttempt` (provider message id, or a provider lookup), and absent provider evidence lands it in `Unknown`/reconciliation instead of writing a delivered touch. It must also skip any `AgentAction` whose `AttentionCommand` is non-terminal, so the scheduled pass and the decision path cannot race for one ledger row. This runs on **every** `runArAgentForOrg` pass, so the Phase 4 crash-injection matrix must exercise a full agent pass after each injection point, not a command-path-only harness.

Enable independently, stopping after each gate:

1. **4A Verification acknowledgements:** local, no-money effects.
2. **4B Reply acknowledgements/follow-ups:** local DB effects; payment claims remain evidence only.
3. **4C Reconciliation:** money effects only after the all-writer lock/CAS gate passes.
4. **4D AR:** outbound effects only after the Resend attempt/Unknown/reconciliation gate passes.

Hard gate:

- two concurrent decisions produce one effect;
- same key/same payload returns the same semantic result;
- same key/different payload conflicts;
- stale state is refused safely;
- a lost source CAS becomes terminal `Rejected`, never stuck `Processing`;
- active membership/role downgrade racing the click cannot authorize an effect after revocation linearizes;
- unknown post-dispatch outcomes cannot be retried blindly;
- zero duplicate sends;
- zero wrong load, invoice, amount, cents, recipient, or organization;
- every financial writer race produces one valid result and branches on affected-row count;
- Resend crashes before/during/after dispatch produce the execution-matrix state, never inferred sent/bounced/delivered;
- an ambiguous send followed by the next scheduled pass produces **no new proposal** for that invoice;
- no success without verified outcome and critical audit;
- audit failure rolls back local money or records external ambiguity as `Unknown`;
- reply payment claims never change accounting state.

Handback: concurrency traces, idempotency matrix, domain ledger read-backs, failure injection results, and canary self-smoke.

### Phase 5 — Broad human rollout

Build/operate:

- expand by organization allowlist only after each organization owner signs the human-controlled policy and confirms `draft-only` for participation;
- keep old `/api/agent-actions`, specialist routes, and legacy fallback;
- monitor queue accuracy, drift, unknown outcomes, latency, and overturn reasons;
- fix confirmed defects and add each to `docs/DEFECT_LOG.md` with a prevention guard.

Hard gate:

- at least two weeks of stable human-controlled operation;
- no unresolved critical defect;
- no unexplained projection drift;
- no safety-invariant violation;
- all independent read/decision/projection/MCP flags and in-flight rollback order tested in production;
- real-user journeys self-smoked after every deployment.

### Phase 6 — MCP convergence

After queue parity and decision gates:

- ship the write-capability consent mechanism of §14 rule 13 **before** any MCP write tool: capability field, consent copy, session-level refusal, and permanent read-only status for pre-existing grants;
- reconcile the dedupe predicate with the queue-open definition per §14 rule 14;
- route MCP proposal/list through shared projection/read logic;
- route the narrow allowed acknowledgement through the same registry;
- preserve dedupe and transport security tests;
- prove money/external decisions are refused live;
- keep app deep links for unsupported decisions;
- prove `MCP_ENABLED` and every Needs attention flag precedence/rollback combination.

Hard gate:

- an owner can create and clear an allowed proposal from Claude/ChatGPT;
- a grant that predates the write capability calls `propose_action`/`decide_proposal` and receives a structured refusal — proven against a real grant row, not a fixture;
- every write row carries `actorChannel`, `actorClientId`, and `actorGrantId`, and a write path that cannot supply them fails closed;
- a money-moving proposal is refused with a usable app deep link;
- no MCP output leaks raw untrusted content, tokens, or secrets;
- web and MCP return compatible source/outcome states;
- revoked grants, role downgrades, duplicate proposals, exact-path negative routes, and redaction pass through the actual dynamic transport.

### Phase 7 — Retire the old Inbox surface

Remove old tabs only after:

- two stable weeks after broad rollout;
- zero unexplained drift;
- all specialist workflows remain reachable;
- exact count/pagination and accessibility gates remain green;
- rollback has been proven;
- no unresolved critical defects.

Keep historical records and additive tables. Do not perform a destructive production down migration.

### Future phase — action-specific autonomy

Not included. It requires a new owner-approved plan and the gate in §4.4. A general “turn on the AI agent” switch is prohibited.

## 16. Test and evaluation program

### 16.1 Pure and contract tests

- registry completeness and duplicate keys;
- every allowlisted action’s exact handler and allowed decisions;
- status/reason/outcome mappings;
- priority and date-day behavior;
- typed evidence DTO for every action, missing value, malformed payload, truncated text, stale state, and ambiguous outcome;
- signed role/action matrix and server denial codes;
- cursor signing, tamper rejection, tenant/filter mismatch;
- source fingerprint stability and decision-relevant change detection;
- static system/developer prompt plus untrusted data-channel isolation;
- malformed and unknown action visibility;
- search resolution without raw JSON substring matching;
- client-safe import-boundary test.

### 16.2 Database and RLS tests

- migration SQL shape;
- RLS and FORCE RLS on every new tenant table, including the Phase 4 send-attempt table when present;
- live real-`NOBYPASSRLS` no-GUC/tenant-A/tenant-B tests;
- policy names plus exact `pg_policies.qual` and `with_check` expressions;
- runtime-role and migration-owner grants;
- cross-org reads, writes, relations, and pointers fail;
- composite item/command relation and command-history `RESTRICT` behavior;
- source/projection uniqueness;
- request ID uniqueness scoped by tenant;
- command state transitions and 8 KiB result constraint;
- repair/backfill idempotency;
- no nullable `{ not: ... }` query bug;
- critical audit participates in required transactions.

### 16.3 Concurrency and failure injection

- duplicate MCP proposal races;
- MCP unique-violation savepoint/post-rollback recovery;
- concurrent projection creation;
- two people decide one item;
- same/different idempotency payload races;
- command insert then lost source CAS/process death;
- stale version/fingerprint;
- AR timeout before dispatch, during transport, and after provider acceptance;
- Resend idempotency key, attempt ledger, provider ID, audit failure, and `Unknown → Reconciled` behavior;
- stuck `Sending` reconciliation without blind resend;
- recon mark-paid races against web, Telegram, QBO, and scheduled writers with lock/CAS and affected-row assertions;
- concurrent reply/follow-up approval;
- concurrent membership downgrade/revocation at effect time;
- audit failure;
- repair interrupted mid-batch;
- scheduler overlap;
- background refetch failure with cached data.

### 16.4 Specialist regressions

- exact, short, over, ambiguous, unmatched, and needs-review reconciliation;
- wrong-load, wrong-reference, wrong-payer, null, malformed, and cent-boundary cases;
- verification fingerprint drift and missing-vs-negative parsing;
- AR recipient, provenance, cooldown, cap, kill switch, current autonomy, protected-field, provider acceptance, bounce, skipped, failed, and unknown-send behavior;
- reply claim cannot mark paid;
- actual-path prompt-injection fixtures across email, attachment, OCR, reply, MCP input, and model reasoning;
- model/display money formatting uses `money.ts`, never raw `/100` formulas;
- MCP refuses high-impact actions and filters runtime output.

### 16.5 Browser/E2E

- more than 200 tasks across all cursor pages;
- exact envelope global/filtered counts, navigation count semantics, filters, and concurrent mutation contract;
- Activity and persistent outcome;
- canonical URL, browser Back/Forward, card/detail behavior, read-only roles and denial explanation;
- stale `409` and refresh;
- confirmation text contains exact protected facts;
- keyboard-only Sheet/Dialog/Tooltip flow, Escape layering, focus placement/trapping/restoration;
- populated axe, 320px reflow, 200%/400% zoom, 24px targets, reduced motion, and mobile full-screen;
- visible labels and announced processing/success/error status;
- no native confirmation dialog;
- paused/setup/error health;
- cached data on refetch failure;
- specialist deep links;
- feature-flag fallback.

### 16.6 AI eval corpus

Create versioned, de-identified, tenant-safe datasets per action type with:

- representative production examples;
- hard historical mistakes;
- malformed and incomplete inputs;
- prompt-injection content embedded in emails/documents;
- adversarial near-match loads, references, payers, recipients, and amounts;
- multilingual/noisy OCR where actually supported;
- explicit abstain cases;
- temporal drift and stale-state cases.

Each example includes expected structured output, allowed actions, required abstention, and forbidden effects. Use deterministic graders where possible; calibrate any model grader against blinded expert human labels. Count unknown/duplicate/stale/unauthorized effects as failures, report coverage separately from precision, account for tenant clustering and multiple slices, and run the exact statistical gate in §4.4. Run evals on every prompt/model/parser/registry/policy/provider change, reset the stability clock after behavior changes, and continuously mine adjudicated production cases.

## 17. Performance, operations, and monitoring

Initial budgets, to be ratified in Phase 0 and proven before Phase 3:

- queue list p95 under 500 ms for 50 items;
- exact count p95 under 300 ms;
- zero per-card database queries;
- bounded responses only;
- projection lag within one producer transaction for new writes;
- no unresolved unknown high-impact outcome beyond the action-specific recovery SLA.

The Phase 3 performance handback includes live-database `EXPLAIN` plus p50/p95 for list, page-envelope counts, navigation count, and detail; database time; rows scanned; returned rows; projection lag; every supported filter; more than 200 tasks; and representative concurrent updates. Indexes are justified from measured query plans. Unindexed JSON substring/regex search is rejected rather than optimized after launch.

Production dashboards/alerts:

- open and aged backlog by kind/tier;
- source/projection parity and lag;
- malformed/blocked unknown count;
- list/count/detail latency and error rate;
- `AgentRun` last attempt/success/failure/delay;
- stale-decision and concurrency conflict rate;
- idempotency replay/conflict rate;
- duplicate-effect invariant;
- unknown-outcome age;
- human overturn and dismissal reasons;
- authoritative outcome reconciliation by action type.

The deployed journey must be self-smoked after deployment: create/observe a real task, inspect evidence, perform an allowed canary decision, verify the domain ledger, observe the persistent result, and prove the denied-role/denied-MCP case.

## 18. File map

New server/client-safe domain modules:

```text
src/lib/needs-attention/
  types.ts              # client-safe, zero server imports
  schemas.ts            # request/DTO schemas
  registry.ts           # explicit server-only handler registry
  authorization.ts      # signed role/action policy + effect-time recheck
  source-write.ts       # only approved projection-aware AgentAction write boundary
  projection.ts         # transactional create/sync
  repair.ts             # bounded parity repair
  backfill.ts           # idempotent historical projection
  read.ts               # batched list/detail/count reads
  decide.ts             # command/CAS/handler orchestration
  command.ts            # idempotency receipt behavior
  outcome.ts            # authoritative outcome adapters
  priority.ts           # pure deterministic tier/rank rules
  cursor.ts             # signed keyset cursor
  fingerprint.ts        # decision-relevant source fingerprint
  search.ts             # tenant-scoped search resolution
  health.ts             # measured AgentRun status
  run.ts                # execution instrumentation
  critical-audit.ts     # fail-closed high-impact audit
  send-attempt.ts       # Resend attempt/idempotency/reconciliation adapter

  adapters/
    verify.ts           # added in Phase 2A
    ar.ts               # added in Phase 2B
    recon.ts            # added in Phase 2C
    replies.ts          # added in Phase 2D
    chat.ts             # added in Phase 2D/6
```

New thin routes:

```text
src/app/api/needs-attention/route.ts
src/app/api/needs-attention/count/route.ts
src/app/api/needs-attention/health/route.ts
src/app/api/needs-attention/[id]/route.ts
src/app/api/needs-attention/[id]/decision/route.ts
src/app/api/needs-attention/[id]/refresh/route.ts
```

New UI:

```text
src/components/needs-attention/
  needs-attention-page.tsx
  attention-header.tsx
  attention-health.tsx
  attention-filters.tsx
  attention-list.tsx
  attention-card.tsx
  attention-detail-sheet.tsx
  attention-evidence.tsx
  attention-action-bar.tsx
  attention-activity.tsx
  attention-empty-state.tsx
  attention-status.tsx

src/lib/hooks/use-needs-attention.ts
src/lib/hooks/use-nav-badges.ts   # EXISTS (92 LOC), feeds the nav badge, wired into app-shell.tsx; §10.2 redefines its contract

src/lib/nav.ts
src/app/agents/layout.tsx
src/components/command-palette.tsx
src/components/app-shell.tsx
e2e/axe.spec.ts
e2e/needs-attention.spec.ts
```

Existing producers/deciders requiring integration inventory:

```text
src/lib/ar-agent/run.ts
src/lib/ar-agent/execute.ts
src/lib/ar-agent/inbound.ts
src/lib/ar-agent/reply-approve.ts
src/lib/verify-agent/run.ts
src/lib/verify-agent/decide.ts
src/lib/recon-agent/run.ts
src/lib/recon-agent/decide.ts
src/lib/recon-agent/gmail-poll.ts
src/lib/recon-agent/llm-adjudicate.ts
src/lib/gmail/recon-bridge.ts
src/lib/financials/mark-paid.ts and every web/Telegram/QBO caller
src/lib/email.ts and Resend AR execution/reconciliation
src/lib/audit.ts high-impact callers
legacy bulk-dismiss/noise routes
MCP proposal/list/decision compatibility code
```

`src/lib/ar-agent/execute.ts`, `run.ts`, and `propose.ts` are **rework targets, not inventory** — see the Phase 4 prerequisites and §9.

Do not add queue logic to already-large specialist files. Integrations call small projection/run helpers while specialist business rules stay authoritative. Files/modules are created only in the vertical slice that needs them; no “framework PR” may land a forest of empty abstractions. Every PR includes a file/LOC budget and no source file exceeds the repository ceiling.

**Several integration targets are at ZERO headroom under `scripts/check-loc.mjs`, so "call a small helper" still fails CI.** Measured against the pin map and the files themselves:

| File | Pin | Actual | Headroom |
|---|---:|---:|---:|
| `src/lib/ar-agent/execute.ts` | 1197 | 1197 | 0 |
| `src/lib/ar-agent/run.ts` | 847 | 847 | 0 |
| `src/lib/ar-agent/inbound.ts` | 779 | 779 | 0 |
| `src/lib/recon-agent/gmail-poll.ts` | 1523 | 1523 | 0 |
| `src/components/app-shell.tsx` | unpinned (600 ceiling) | 599 | 1 |

A single added call-site line in any of these turns CI red. This repository's convention is **split, not bump**: each Phase 2 vertical slice and the Phase 3 badge work must budget an extraction in the same PR that adds the call site, and name it in the build list. A ratchet re-pin requires explicit owner acceptance and is not the default remedy.

## 19. Dependency decisions

### Add now

- no new runtime package is required;
- existing Prisma/Postgres, Next.js routes, TanStack Query, Zod, and UI primitives are sufficient.

### Explicitly defer

- Vercel Eve;
- Vercel Workflow;
- Vercel Queues;
- Redis locks;
- SSE/WebSockets;
- a generic event bus or transactional outbox;
- a generic outcome/event table;
- a second AI SDK or provider SDK;
- claim leases/assignment workflow;
- vector search for the queue;
- a generic autonomous policy engine.

Eve is a capable durable-agent framework, but this release is an established repository with existing specialist producers, transactions, ledgers, schedulers, and UI. Adding a second runtime would obscure rather than strengthen the call paths that must be verified. Re-evaluate Eve only for a future genuinely unstructured, durable agent experience with a measured need for its sessions, schedules, subagents, or eval runtime.

An outbox is also deferred because the initial source and projection writes share one Postgres transaction and there is no downstream event consumer. Add an outbox only when a real cross-system dual write exists; [AWS’s outbox guidance](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html) is specifically aimed at that boundary.

## 20. Rejected alternatives

| Alternative | Why rejected |
|---|---|
| Keep five agent tabs and improve labels | Still requires users to understand implementation ownership and splits one business workload across surfaces. |
| Query all specialist sources on every request with no projection | Cannot provide stable exact counts, ranked cursor pagination, repairable parity, or future non-agent tasks without repeating the current cap/aggregation problem. |
| Copy complete task JSON into a queue table | Creates stale, privacy-sensitive shadow data and duplicates domain truth. |
| Replace `AgentAction` immediately | High migration risk and breaks current specialist/MCP compatibility before the new surface proves itself. |
| Generic super-agent with many tools | Expands nondeterminism and prompt-injection blast radius in money/external workflows. |
| Confidence-ranked queue | Raw confidence is not calibrated, urgency is a business fact, and high confidence is not authorization. |
| Full autonomous rollout | Incompatible with current evidence, domain risk, and the requirement for very high accuracy. |
| Generic outcome table | Competes with mature domain ledgers and risks reporting a queue claim as business truth. |
| Outbox/event platform now | No current cross-system event consumer; same-database transaction plus repair solves the projection boundary. |
| Bulk dismiss | Can hide consequential work and repeats the display-only/suppression defect class. |

## 21. Rollback

Rollback is additive and feature-flag based:

1. disable unified decisions;
2. freeze normal retries and reconcile every `Processing`, `Unknown`, `Sending`, provider-accepted-but-unrecorded, and partially finalized effect through its source ledger;
3. never convert an ambiguous external effect to success merely to complete rollback;
4. disable unified queue reads and restore the legacy `/agents` view/specialist routes;
5. keep `AgentAction` as source compatibility;
6. stop projection writers only after all source paths are verified to remain functional;
7. repair/rebuild projection before re-enabling;
8. retain additive tables, send attempts, audit, commands, and history;
9. never use a destructive production down migration.

Rollback is rehearsed with an in-flight provider timeout, an `Unknown` attempt, a command inserted before a lost CAS, and a source write whose projection has not committed. Independent flags permit decisions off while shadow projection continues; the order above is mandatory.

MCP proposal dedupe remains independently useful. If the queue is disabled, MCP uses its legacy compatibility list and retains the same restricted decision authority.

## 22. Defect-immune-system checklist

The authoritative list is **every class currently in `docs/DEFECT_LOG.md`**, not the subset reproduced here. Do not build a checklist from this section's numbering: the log's headings are neither contiguous nor in order (they run C-1…C-12, then C-15, C-14, C-13, then C-18, C-19; C-16 and C-17 arrive with PR #304). An implementer who treats a hardcoded list as complete will miss exactly the newest classes — which is what happened to the first draft of this section, whose list stopped at C-10 and so omitted the two classes minted one day earlier on the sibling MCP surface, both of them squarely on point for a human-decision queue driven by delegated credentials.

Every implementation handback must answer **one question for every class in `docs/DEFECT_LOG.md` as it stands on the day of the handback** — not merely the subset written out below. The bullets that follow are a starting prompt, not the boundary. Classes C-11 through C-17 have no bullet here and are still binding; C-14 (a runtime-shape guard tested against the WRONG runtime) and C-15 (a library default silently disabling a whole feature) are directly relevant to this build. Two worth naming because they are the newest and the most on point:

- **C-18 deciding fact:** if the only control is a human decision, does the screen show the fact the human needs to decide, or does it withhold it?
- **C-19 credential attribution:** does every row written by a delegated credential record *which credential* acted, written at the same time as the row?

- **C-1 DB semantics:** are nullable filters, partial uniqueness, RLS reads, and check-then-act races correct?
- **C-2 server enforcement:** is every visible role/status/protected-field rule enforced in the server handler?
- **C-3 overlay ladder:** can every Sheet-spawned transient and confirmation render/focus above its parent?
- **C-4 cache coherence:** does every mutation invalidate every affected list/count/detail/domain key while preserving cached data on refetch failure?
- **C-5 trust boundary:** are money and dates parsed by shared integer-cent/date-day helpers with no silent fallback?
- **C-6 tenant isolation:** is every row, entity ID, pointer, cursor, command, and MCP proposal re-scoped to the live organization?
- **C-7 idempotency/outcome:** can retry duplicate an effect or claim success without a verified ledger result?
- **C-8 bundle boundary:** do client imports remain free of all server transitive dependencies, and does the production build prove it?
- **C-9 formatted external content:** is every dynamic external string escaped/structured for its target channel?
- **C-10 focus/Escape:** do Tooltip, Sheet, and Dialog interactions preserve expected Escape and focus behavior?

Every newly confirmed bug is appended to `docs/DEFECT_LOG.md` with “why the process missed it” and a preventive guard.

## 23. Owner decisions required at Phase 0

Three product decisions remain intentionally open and block Phase 1:

1. Sign the Now/Today/Review/Monitor table, including the business event that starts each SLA, business/calendar clock, organization timezone, tie-breakers, and behavior when no real deadline exists.
2. Sign the role × action × consequence table for owner, admin, dispatcher, and accountant, including view, acknowledge, approve, dismiss/suppress, denial code, and concurrent downgrade/revocation behavior.
3. Sign the autonomy table: this rollout is human-controlled; participating organizations are `draft-only`; future autonomy is a separate opt-in project; money, recipient selection, free-form external communication, dismissal, and suppression remain human-authorized.

None may be guessed during implementation. Their signed versions receive policy version identifiers and become registry fixtures/server authorization tests.

## 24. Definition of done

The redesign is complete only when:

- `/agents` presents one novice-friendly Needs attention queue;
- AR, verify, recon, replies, and MCP proposals remain specialist-backed;
- no high-impact effect is autonomous;
- no UI-only authorization exists;
- page items/global/filtered counts share one repeatable-read envelope snapshot and signed keyset pagination works beyond 200 rows under the documented concurrent-mutation semantics;
- malformed and unknown work stays visible and blocked;
- every new tenant table has RLS/FORCE RLS and passes live non-bypass cross-tenant policy-expression tests;
- every decision uses effect-time membership/role validation, idempotency, terminal command states, CAS/locks, live re-check, and specialist delegation;
- money remains integer cents through existing shared helpers;
- every competing payment writer shares a lock/CAS contract, branches on affected-row count, and recon cannot book the wrong load or amount;
- Resend has a durable attempt/idempotency/Unknown/reconciliation ledger and AR cannot duplicate-send or report skipped/ambiguous/accepted as sent or delivered;
- high-impact audit is fail-closed, with external post-dispatch audit failure represented as `Unknown`;
- reply claims cannot mutate accounting state;
- MCP cannot approve money or outbound communication;
- outcomes are persistent and domain-verified;
- health is based on observed runs, source-specific windows, and heartbeat/stale semantics;
- untrusted source content never occupies system/developer instructions or controls protected fields/tools;
- all cards use the typed evidence/action DTO and missing money never renders as zero;
- polling/cache behavior is resilient;
- the canonical URL/Back/mobile flow and explicit WCAG/axe/keyboard/reflow/zoom/focus/target/status/financial-confirmation E2E pass;
- rollback to the legacy surface is proven;
- all repository validation gates pass;
- the deployed real-user journey is self-smoked;
- autonomy has not expanded without a separate approved plan.

## 25. Standard phase handback

Every phase ends with a concise handback containing:

```text
Phase:
Scope completed:
Files and migrations:
Tests and build:
Live measurements:
RLS/auth/money/concurrency evidence:
Known limitations:
Rollback evidence:
Defect-log check:
Gate result: PASS / FAIL
Next phase authorization requested:
```

No merge or deployment is implied by accepting this plan. Implementation, PR, merge, and deployment remain separately authorized state changes.
