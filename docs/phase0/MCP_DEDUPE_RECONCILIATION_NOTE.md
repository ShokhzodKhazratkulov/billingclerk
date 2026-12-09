# MCP dedupe vs. queue-openness reconciliation (plan §14 rule 14)

Design note only — no code in this change. Written as the Phase 6 prerequisite
handback rule 14 requires; the actual fix ships with Phase 6, not before.

## The divergence

`AgentAction`'s dedupe key is enforced by one partial unique index:

```sql
-- prisma/migrations/20260804010000_mcp_phase1_propose_dedupe/migration.sql:71-73
CREATE UNIQUE INDEX "AgentAction_open_dedupe_unique"
  ON "AgentAction"("orgId", "agent", "dedupeKey")
  WHERE "dedupeKey" IS NOT NULL AND "status" = 'Proposed';
```

`propose_action`'s retry-idempotency guarantee depends on this predicate
meaning exactly "the one open row for this exact proposal" — a retried MCP
call collides with the still-`Proposed` original (P2002 → return it), while a
genuinely new proposal is free once the original has left `Proposed`
(`Dismissed`, `Approved`, `AutoExecuted`, `Expired`, or, per
`AgentAction.status`'s own doc comment in `prisma/schema.prisma:2075-2082`,
`"Edited"` — "human changed the draft, then OK'd").

`NeedsAttentionItem`'s definition of "open" is different and is not a status
literal comparison at all: §10.2 defines the navigation badge as
`Open + Processing + Blocked`, and a decided-with-edits chat-agent proposal
plausibly lands in `Processing` (decided, effect/command still in flight)
rather than a terminal `state` — that is precisely what §10.4's generic
`editedPayload` decision path (`POST /api/needs-attention/:id/decision`) is
built to do once it drives a `chat-agent` row's decision.

Once that path ships, both of these become true for the same row at once:

- `AgentAction.status` has left `'Proposed'` (it is now `'Edited'`) →
  **outside** the partial index → a second `propose_action` call with the
  same `(orgId, agent, dedupeKey)` is no longer blocked by the constraint.
- `NeedsAttentionItem.state` is still `Processing` (or `Open`, depending on
  where in the command lifecycle it sits) → **open** by §10.2's definition.

The database constraint and the application's "is this still open" concept
have silently diverged — a C-1-class bug (a database constraint and an
application-layer assumption disagreeing about the same fact), except this
one does not exist yet: no code path today can move a `chat-agent` row out of
`'Proposed'` while its projection is still open, so it is unreachable before
Phase 6 and **must not ship with it**, per rule 14's own text.

## Options

**A — Widen the partial predicate.**
`WHERE "dedupeKey" IS NOT NULL AND "status" IN ('Proposed', 'Edited')`.
Cheapest fix, stays entirely inside `AgentAction`, no projection schema
change. Downside: it re-encodes "open" as a literal status list a SECOND
time, disconnected from `NeedsAttentionItem.state`/§10.2's `Open + Processing
+ Blocked` definition. Every future status this codebase adds to
`AgentAction.status` that is "decided but the projection still shows it
open" (a plausible shape for any generic-decision-path outcome, not just
`Edited`) requires remembering to touch this migration again — the exact
"two definitions of the same fact, kept in sync by discipline instead of
structure" pattern the DEFECT_LOG's C-1 class exists to flag. It also does
not answer the case where `Processing` outlives `Edited` (command dispatch
delay) — the index would need `'Edited'` in the predicate, but the row is
"open" because of `NeedsAttentionItem.state`, not because `AgentAction.status`
still says so; the two systems are coincidentally aligned today, not
structurally guaranteed to stay aligned.

**B — Dedupe against `NeedsAttentionItem`'s own open state (recommended).**
Project `AgentAction.dedupeKey` onto `NeedsAttentionItem` (a new nullable
`dedupeKey` column, additive migration, populated by the same dual-write
`propose_action` already performs per rule 5) and enforce the *actual*
identity/openness constraint there instead:

```sql
CREATE UNIQUE INDEX "NeedsAttentionItem_open_dedupe_unique"
  ON "NeedsAttentionItem"("orgId", "sourceAgent", "dedupeKey")
  WHERE "dedupeKey" IS NOT NULL
    AND "state" IN ('Open', 'Processing', 'Blocked');
```

This collapses the two independently-evolving definitions of "open" into
one: the same `state` vocabulary §10.2's badge and every other queue read
already use becomes the ONLY place "is this open" is decided, and the
partial predicate is a direct restatement of that vocabulary rather than a
parallel status list on a different table. It costs a schema change
(`NeedsAttentionItem` gains a column) and a decision about whether the
existing `AgentAction`-side index is retired, kept as defense-in-depth, or
narrowed to legacy (pre-projection) rows only — that decision, plus the
dual-write/backfill shape for the new column, is exactly what belongs in the
Phase 6 design doc this note is a placeholder for.

## Recommendation

Option B. Option A is a same-day patch that re-introduces the exact class
rule 14 already caught once (a second literal-status encoding of "open"),
and this codebase's own migration precedent (`0_squashed_baseline`'s
`AgentAction_verify_open_unique` / `AgentAction_recon_open_unique`, and this
same file's `AgentAction_open_dedupe_unique`) already treats "define openness
once, index against it" as the standing idiom — Option B is that idiom
applied to the table that is actually the queue's source of truth for
openness. Land it as part of the Phase 6 slice that ships §10.4's generic
decision path, since that path is the trigger condition rule 14 names; do not
land the write-capability substrate in this change and the dedupe
reconciliation in a later one under the assumption the gap stays
unreachable — confirm no other decision path can move a `chat-agent` row out
of `'Proposed'` before Phase 6 begins.
