import "server-only";

import { logAction, systemActor } from "@/lib/audit";
import { isTerminalItemState } from "@/lib/inbox/contract";
import { registerInboxTickHook } from "@/lib/inbox/tick-hooks";
import { withOrg } from "@/lib/with-org";
import { parseGraphThreadId } from "../thread-id";
import { DECIDE_GRAPH, R10_GRAPHS, itemIdFromDecideScopeKey } from "./graph-ids";

/**
 * THE DRAIN — supersede graph threads that can never be resumed, and say so.
 *
 * A checkpoint is a suspended DELIBERATION. Three things can make one permanently
 * unresumable, and all three are silent by default:
 *
 *  1. THE ITEM SETTLED WITHOUT THE GRAPH. This is the NORMAL path, not an
 *     anomaly: `decide@v1` is downstream of the executor, and an item is fully
 *     decidable with the graph absent (`decide.ts`, the effect-first resume
 *     law). Any time an execution resumes nothing — a process died between the
 *     commit and the resume, a decision was made from a surface that never
 *     opened a thread — the thread is left suspended on an `interrupt()` for a
 *     question that has already been answered.
 *  2. THE ITEM IS GONE. Nothing to ask about.
 *  3. VERSION SKEW. `graphVersion` is the FIRST segment of a thread id, so a
 *     redeployed v2 graph derives a DIFFERENT thread id for the same scope and
 *     the saver refuses the v1 thread outright ("a redeployed graph can refuse a
 *     checkpoint it did not write", `prisma/schema.prisma`). Correct, and it
 *     leaves v1's rows sitting in the table with no code path that can ever read
 *     them again.
 *
 * SUPERSEDING IS A DELETE, ON PURPOSE, AND IT IS SAFE FOR EXACTLY ONE REASON:
 * a checkpoint is not a receipt (`docs/INBOX_CONTRACT.md` §0). Every fact that
 * matters is in `InboxItem` / `InboxCommand` / the domain rows; the checkpoint
 * holds only what a graph was thinking. I-0 states the cost of destroying one in
 * a single line — recomputation — and RE-DERIVATION IS ALREADY SCHEDULED: an
 * item that still needs a decision keeps its card, and the sweep graphs re-derive
 * proposals on their own cadence. So the drain writes no item state, seeds no
 * card, and cancels nothing; it removes dead deliberations and audits that it
 * did.
 *
 * THE DELETE IS THE ONE `deleteThread` REFUSES TO DO, AND THAT IS NOT A
 * CONTRADICTION. `PrismaCheckpointSaver.deleteThread` throws because its
 * signature carries a bare thread id with NO org, so honouring it would mean an
 * unscoped cross-tenant delete; its doc names the correct owner: "the retention
 * cron, which deletes inside `withOrg` on an explicit org". This is that caller —
 * every statement below runs inside `withOrg(orgId, …)` on an org the tick
 * enumerated, and every `where` names that org.
 *
 * BUDGET-AWARE, like every tick hook: it stops on its deadline and reports how
 * much it left. A drain that overruns steals the tick's remaining tenants
 * (D-2026-0719-9), and there is nothing urgent about a dead checkpoint.
 */

export const GRAPH_DRAIN_TICK_HOOK_NAME = "graph-thread-drain";
/** Small on purpose — see the header. The next tick continues the backlog. */
export const GRAPH_DRAIN_BUDGET_MS = 2_000;
/** Ceiling on threads EXAMINED per call, a backstop to the wall-clock budget
 *  (the `MAX_BUCKETS_PER_STREAM_PER_CLOSE` doctrine: a count is not a time). */
export const GRAPH_DRAIN_MAX_THREADS = 200;

export type DrainReason =
  | "item_settled"
  | "item_missing"
  | "version_skew"
  | "unparseable_thread_id"
  | "unscoped_thread";

export interface SupersededThread {
  readonly threadId: string;
  readonly graphKey: string;
  readonly reason: DrainReason;
  readonly checkpointsDeleted: number;
  readonly writesDeleted: number;
}

export interface DrainResult {
  readonly orgId: string;
  /** Distinct threads examined this call. */
  readonly examined: number;
  readonly superseded: readonly SupersededThread[];
  /** True when the budget or the thread ceiling stopped the walk with candidates
   *  left — latency, never loss. */
  readonly truncated: boolean;
}

export interface DrainOptions {
  readonly budgetMs?: number;
  readonly maxThreads?: number;
  /** Injected so a test proves the deadline is ENFORCED rather than sleeping. */
  readonly clock?: () => number;
}

const CURRENT_VERSION_BY_KEY = new Map(R10_GRAPHS.map((g) => [g.graphKey, g.graphVersion]));

/** Why this thread is dead, or `null` when it is still live. */
async function classify(
  orgId: string,
  threadId: string,
  graphKey: string
): Promise<DrainReason | null> {
  let scopeKey: string;
  let threadVersion: string;
  try {
    const parts = parseGraphThreadId(threadId);
    scopeKey = parts.scopeKey;
    threadVersion = parts.graphVersion;
  } catch {
    // The saver only ever writes canonical ids, so this row predates it or was
    // written by something else. Either way nothing can read it back.
    return "unparseable_thread_id";
  }
  const current = CURRENT_VERSION_BY_KEY.get(graphKey);
  if (current !== undefined && threadVersion !== current) return "version_skew";
  // Only `decide` threads are bound to an item; the sweep/intake/watch threads
  // are bound to a DAY and are drained by version skew alone (their retention is
  // the retention cron's business, not the drain's).
  if (graphKey !== DECIDE_GRAPH.graphKey) return null;

  const itemId = itemIdFromDecideScopeKey(scopeKey);
  if (!itemId) return "unscoped_thread";
  const item = await withOrg(orgId, (tx) =>
    tx.inboxItem.findFirst({ where: { orgId, id: itemId }, select: { state: true } })
  );
  if (!item) return "item_missing";
  return isTerminalItemState(item.state) ? "item_settled" : null;
}

async function supersede(
  orgId: string,
  threadId: string,
  graphKey: string,
  reason: DrainReason
): Promise<SupersededThread> {
  const deleted = await withOrg(orgId, async (tx) => {
    // Writes first: they reference the checkpoint they belong to, and a crash
    // between the two must leave orphaned WRITES (which nothing reads without
    // their checkpoint) rather than orphaned CHECKPOINTS carrying stale pending
    // writes that a resume would apply.
    const writes = await tx.inboxCheckpointWrite.deleteMany({ where: { orgId, threadId } });
    const checkpoints = await tx.inboxCheckpoint.deleteMany({ where: { orgId, threadId } });
    await logAction(
      systemActor(orgId, "inbox-graph-drain"),
      {
        action: "inbox.graph_thread.superseded",
        entityType: "InboxCheckpoint",
        entityId: threadId,
        changes: {
          after: {
            graphKey,
            reason,
            checkpointsDeleted: checkpoints.count,
            writesDeleted: writes.count,
          },
        },
      },
      tx
    );
    return { writes: writes.count, checkpoints: checkpoints.count };
  });
  return {
    threadId,
    graphKey,
    reason,
    checkpointsDeleted: deleted.checkpoints,
    writesDeleted: deleted.writes,
  };
}

/** Walk one org's graph threads and supersede the dead ones. */
export async function drainOrphanedGraphThreads(
  orgId: string,
  options: DrainOptions = {}
): Promise<DrainResult> {
  const clock = options.clock ?? Date.now;
  const budgetMs = options.budgetMs ?? GRAPH_DRAIN_BUDGET_MS;
  const maxThreads = options.maxThreads ?? GRAPH_DRAIN_MAX_THREADS;
  const deadlineAt = clock() + budgetMs;

  const graphKeys = R10_GRAPHS.map((g) => g.graphKey);
  const candidates = await withOrg(orgId, (tx) =>
    tx.inboxCheckpoint.findMany({
      where: { orgId, graphKey: { in: graphKeys } },
      distinct: ["threadId"],
      select: { threadId: true, graphKey: true },
      orderBy: { threadId: "asc" },
      // +1 so "there were more than the ceiling" is observable rather than
      // indistinguishable from "exactly the ceiling".
      take: maxThreads + 1,
    })
  );
  const overCeiling = candidates.length > maxThreads;
  const walk = overCeiling ? candidates.slice(0, maxThreads) : candidates;

  const superseded: SupersededThread[] = [];
  let examined = 0;
  let stoppedEarly = false;
  for (const candidate of walk) {
    if (clock() >= deadlineAt) {
      stoppedEarly = true;
      break;
    }
    examined += 1;
    const reason = await classify(orgId, candidate.threadId, candidate.graphKey);
    if (reason === null) continue;
    superseded.push(await supersede(orgId, candidate.threadId, candidate.graphKey, reason));
  }

  return { orgId, examined, superseded, truncated: overCeiling || stoppedEarly };
}

/**
 * TICK WIRING. Registered here and imported for its side effect by `tick.ts` —
 * the two-line recipe `tick-hooks.ts` documents. A hook is a bystander on the
 * tick's per-org budget, so it takes the SMALLER of what is left and its own
 * small ceiling, exactly as the signal-watch hook does.
 */
registerInboxTickHook({
  name: GRAPH_DRAIN_TICK_HOOK_NAME,
  run: async ({ orgId, remainingMs }) => {
    const budgetMs = Math.max(
      0,
      Math.min(GRAPH_DRAIN_BUDGET_MS, remainingMs ?? GRAPH_DRAIN_BUDGET_MS)
    );
    await drainOrphanedGraphThreads(orgId, { budgetMs });
  },
});
