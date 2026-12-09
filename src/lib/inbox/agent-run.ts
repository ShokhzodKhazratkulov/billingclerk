/**
 * `AgentRun` telemetry — the observed execution boundary of a specialist
 * (plan §6.3, and Phase 2's "instrument actual specialist execution boundaries
 * with `AgentRun`", line 1227).
 *
 * WHY IT IS NOT IN THE PER-CARD TRANSACTION. A run must be OBSERVED even when
 * its cards fail: plan §6.3's health semantics distinguish "Error — the latest
 * terminal attempt failed" from "Never run", and both readings require a row
 * that survives the failure that produced them. So each function below opens
 * its own tenant transaction (`withOrg`, RLS-governed) rather than riding the
 * caller's.
 *
 * FAILING TELEMETRY NEVER FAILS THE RUN. Every write is wrapped and reported
 * through `captureError` — the same fail-open contract `src/lib/audit.ts`
 * documents for its low-impact logger. `startAgentRun` returns `null` when it
 * could not write, and `finishAgentRun` is a no-op for a `null` id, so a
 * caller's happy path is two unconditional calls with no branching.
 *
 * ── TWO DELIBERATE EXCEPTIONS, STATED SO NEITHER READS AS AN OVERSIGHT ──
 *
 * (1) NOT FLAG-GATED, ON PURPOSE. `NEEDS_ATTENTION_PROJECTION_WRITE` gates the
 * projection — the rows a human would read. These rows are pure observability
 * with no user surface, and OBSERVABILITY PRECEDES ENABLEMENT: Phase 2's own
 * exit gate is "run health matches observed scheduler/manual behavior", which
 * is unmeasurable by telemetry that only starts existing once the feature it
 * would have justified is already on. Gating this would make the gate depend on
 * the decision it exists to inform. A reviewer asking "why is this the one
 * ungated writer in the slice?" is asking the right question and this is the
 * answer; it is not an omission to be tidied up later.
 *
 * (2) A FAILED FINISH LEAVES THE ROW `Running` FOREVER. `finishAgentRun`
 * swallows its own write failure (see its fail-open contract above), so a run
 * whose terminal update could not commit — a dropped connection at exactly the
 * wrong moment, an RLS/tenant fault, a process killed between the work and the
 * finally — keeps `status: "Running"` with `heartbeatAt`/`startedAt` frozen at
 * the instant it began. Nothing ever repairs it, because the guarded
 * `updateMany` needs a caller and that caller is gone.
 *
 * WHAT HEALTH DERIVATION MUST THEREFORE DO. A `Running` row whose
 * `heartbeatAt` (falling back to `startedAt`) is older than the agent's
 * observed run window is `unknown` — NOT `Crashed`, NOT `Failed`, and NOT
 * `Running`. The distinction is load-bearing in both directions: plan §6.3
 * separates "Error — the latest terminal attempt failed" from "Never run", and
 * a stale `Running` row is neither. Reading it as still-running makes a dead
 * agent look alive (the exact silent failure this table exists to prevent);
 * reading it as failed fabricates a terminal attempt that was never observed
 * and would trip an alert on a run that may well have succeeded. The honest
 * answer is that the run's outcome was never recorded, and health must say so.
 *
 * Plan §6.3's boundary is a hard rule: no prompts, no model output, no email
 * bodies, no tokens, no traces in this table.
 */
import "server-only";

import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";

/** Plan §6.3: `status String // Running | Succeeded | Failed | Partial | Skipped`. */
export const AGENT_RUN_STATUSES = ["Running", "Succeeded", "Failed", "Partial", "Skipped"] as const;

export type AgentRunStatus = (typeof AGENT_RUN_STATUSES)[number];

/** How the run was started. A closed vocabulary so "cron" and "manual" health
 *  windows stay separable — plan §6.3's "Delayed: no meaningful success inside
 *  the observed schedule/SLA window" is a statement about the SCHEDULED path. */
export const AGENT_RUN_TRIGGERS = ["cron", "manual", "webhook"] as const;

export type AgentRunTrigger = (typeof AGENT_RUN_TRIGGERS)[number];

export interface StartAgentRunInput {
  orgId: string;
  /** The specialist's own namespace — the same string as
   *  `AgentAction.agent`/`NeedsAttentionItem.sourceAgent` (e.g. "money-verify"). */
  agent: string;
  trigger: AgentRunTrigger;
  /** The caller's frozen instant. */
  now: Date;
  correlationId?: string | null;
  /** INBOX R5 — which graph the in-repo tick was driving (`GraphSchedule.graphKey`).
   *  Omitted for every non-graph caller, which stays the normal case: a run
   *  without a graph is not an error (schema comment, INBOX_CONTRACT §8). */
  graphKey?: string | null;
  /** The graph thread this run belongs to, when one exists. Inert until R9
   *  installs the checkpointer; carried now so the liveness rows the tick
   *  writes from today are joinable to the threads that arrive later. */
  threadId?: string | null;
}

/**
 * Open a `Running` row. Returns its id, or `null` when the telemetry write
 * failed — never throws, so a caller never loses a run because health could
 * not be recorded.
 */
export async function startAgentRun(input: StartAgentRunInput): Promise<string | null> {
  try {
    return await withOrg(input.orgId, async (tx) => {
      const row = await tx.agentRun.create({
        data: {
          orgId: input.orgId,
          agent: input.agent,
          trigger: input.trigger,
          status: "Running",
          startedAt: input.now,
          heartbeatAt: input.now,
          correlationId: input.correlationId ?? null,
          graphKey: input.graphKey ?? null,
          threadId: input.threadId ?? null,
        },
        select: { id: true },
      });
      return row.id;
    });
  } catch (e) {
    captureError(e, {
      scope: "needs-attention.agentRun.start",
      extra: { orgId: input.orgId, agent: input.agent, trigger: input.trigger },
    });
    return null;
  }
}

export interface FinishAgentRunInput {
  orgId: string;
  /** The id `startAgentRun` returned. `null` (its failure value) is a no-op. */
  runId: string | null;
  status: AgentRunStatus;
  now: Date;
  /** A BOUNDED code, never a stack or a provider body (plan §6.3). */
  errorCode?: string | null;
  /** INBOX R5 — `InboxItem`s this run created or updated.
   *  OMIT IT (or pass `null`) WHEN THE RUN DID NOT COUNT. `0` is a positive
   *  claim that the run looked and found nothing, which is precisely the
   *  drought signal that must never be fabricated (C-5; schema comment). At R5
   *  no producer writes `InboxItem` at all, so every tick-driven run passes
   *  `null` here — an honest "not counted", not a fake zero. */
  itemsTouched?: number | null;
  /** INBOX R5 — `true` only when the run stopped on its deadline budget.
   *  `false` means budget accounting RAN and the run finished inside its box;
   *  `null`/omitted means no budget accounting applied to this row. */
  budgetExhausted?: boolean | null;
}

/**
 * Close a run with its terminal status. Guarded on `status: "Running"` so a
 * second call (a retry, a double-finally) cannot rewrite a terminal row — the
 * same idempotent-flip discipline the agent's own card writes use.
 *
 * IF THIS WRITE FAILS THE ROW STAYS `Running` PERMANENTLY — see exception (2)
 * in the module header for what health derivation owes that row.
 */
export async function finishAgentRun(input: FinishAgentRunInput): Promise<void> {
  const runId = input.runId;
  if (runId === null) return;
  try {
    await withOrg(input.orgId, async (tx) => {
      await tx.agentRun.updateMany({
        // `runId`, not `input.runId as string`: the early return above already
        // narrows it, and the cast was re-asserting a fact the compiler could
        // prove — the kind of "harmless" assertion that survives a refactor
        // that makes it false.
        where: { orgId: input.orgId, id: runId, status: "Running" },
        data: {
          status: input.status,
          finishedAt: input.now,
          heartbeatAt: input.now,
          errorCode: input.errorCode ?? null,
          itemsTouched: input.itemsTouched ?? null,
          budgetExhausted: input.budgetExhausted ?? null,
        },
      });
    });
  } catch (e) {
    captureError(e, {
      scope: "needs-attention.agentRun.finish",
      extra: { orgId: input.orgId, runId: input.runId, status: input.status },
    });
  }
}

/**
 * A bounded error code for `AgentRun.errorCode`. Prisma error codes and short
 * `Error.name`s survive; anything else collapses to `"error"`. Deliberately
 * NOT the message: plan §6.3 forbids traces here, and an unbounded provider
 * string is exactly what that rule exists to keep out.
 */
export function boundedAgentRunErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code.length > 0 && code.length <= 32) return code;
  if (error instanceof Error && error.name.length > 0 && error.name.length <= 32) return error.name;
  return "error";
}
