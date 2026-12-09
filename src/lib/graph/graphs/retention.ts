import "server-only";

import { withOrg } from "@/lib/with-org";
import { parseGraphThreadId } from "../thread-id";
import { DECIDE_GRAPH } from "./graph-ids";

/**
 * CHECKPOINT RETENTION — the cron `prisma-saver.ts` names as the owner of every
 * checkpoint delete, finally written.
 *
 * TWO PLACES PROMISED THIS AND NEITHER DELIVERED IT (R10 review, MED):
 *
 *   `PrismaCheckpointSaver.deleteThread` throws, and says why: its signature
 *   carries a bare thread id with no org, so honouring it would mean an unscoped
 *   cross-tenant delete — "checkpoint retention is owned by the retention cron,
 *   which deletes inside `withOrg` by age."
 *   `drain.ts` repeats the same referral for the rows it does not own.
 *
 * `/api/cron/retention` had ZERO `InboxCheckpoint` coverage, so the rows grew
 * without limit. The compounding failure is the one that actually bites: the
 * drain examines at most `GRAPH_DRAIN_MAX_THREADS` (200) threads per call, and a
 * table filling with dead DAY-SCOPED threads saturates that ceiling — after
 * ~200 accumulated sweep/intake/watch days the drain reports `truncated` on
 * every run and never reaches the decide threads it exists to supersede.
 *
 * ── WHY A WHOLE THREAD AT A TIME, NEVER A ROW AT A TIME ────────────────────
 * A thread is eligible only when its NEWEST checkpoint is older than the window.
 * Deleting rows individually could prune a thread's history out from under a
 * surviving head — a checkpoint whose parent no longer exists — which is a shape
 * nothing here has ever been tested against. Whole threads only.
 *
 * ── THE TWO WINDOWS, AND WHY THEY DIFFER BY 76 DAYS ───────────────────────
 *
 *   DAY-SCOPED (`sweep` / `intake` / `watch`) — 14 days, unconditionally, live
 *   or suspended. Their scope key IS a UTC day: once that day is past, nothing
 *   will ever invoke the thread again, and I-0 says the cost of destroying it is
 *   recomputation — the sweep runs again tomorrow.
 *
 *   DECIDE — 90 days. A decide thread is bound to an ITEM, not a day, so age
 *   alone does not prove it is finished. 90 days is chosen as the conservative
 *   branch and applied to finished and suspended threads alike: keeping a
 *   completed deliberation 76 days longer than necessary costs rows, while
 *   deleting a live one early costs an owner's suspended question. Deleting one
 *   is nevertheless SAFE and not merely tolerable — an item with no thread is
 *   fully decidable, which is the R10 gate (`decide-kill.db.test.ts`).
 *
 * An UNPARSEABLE thread id gets the LONGER window on purpose: this function
 * cannot tell what wrote it, and the drain already supersedes such rows on its
 * own (`drain.ts`), so retention has no reason to be the aggressive one.
 *
 * BUDGET-AWARE AND KEYSET-BATCHED, org-scoped under `withOrg`, exactly like the
 * tick's own walks: the cursor is `threadId` ascending, checkpointed nowhere
 * because a partial pass is simply resumed by the next daily run.
 */

/** `sweep` / `intake` / `watch` — the thread's scope key is a UTC day. */
export const DAY_SCOPED_CHECKPOINT_RETENTION_DAYS = 14;
/** `decide` — bound to an item, so age alone proves less. */
export const DECIDE_CHECKPOINT_RETENTION_DAYS = 90;

/** Threads examined per query. Small: this runs inside a daily cron that also
 *  purges three other tables, and an unfinished pass resumes tomorrow. */
export const CHECKPOINT_REAP_BATCH = 100;
/** Wall-clock ceiling for ONE org's reap. */
export const CHECKPOINT_REAP_BUDGET_MS = 5_000;

export interface ReapedThread {
  readonly threadId: string;
  readonly graphName: string;
  readonly checkpointsDeleted: number;
  readonly writesDeleted: number;
}

export interface ReapResult {
  readonly orgId: string;
  readonly threadsExamined: number;
  readonly threadsReaped: number;
  readonly checkpointsDeleted: number;
  readonly writesDeleted: number;
  /** True when the budget stopped the walk with threads left. Latency, never
   *  loss: tomorrow's run resumes from the beginning and reaches them. */
  readonly truncated: boolean;
  readonly reaped: readonly ReapedThread[];
}

export interface ReapOptions {
  readonly budgetMs?: number;
  readonly batchSize?: number;
  /** Injected so a test proves the deadline is ENFORCED rather than sleeping. */
  readonly clock?: () => number;
  /** Overrides for the two windows, so a test does not have to fabricate rows
   *  90 days old to exercise the decide branch. */
  readonly dayScopedRetentionDays?: number;
  readonly decideRetentionDays?: number;
}

/** Which window applies, derived from the thread id itself — the id is the
 *  authority on which graph owns a thread (`thread-id.ts`). */
function cutoffFor(
  threadId: string,
  cutoffs: { dayScoped: Date; decide: Date }
): { cutoff: Date; graphName: string } {
  try {
    const parts = parseGraphThreadId(threadId);
    return parts.graphName === DECIDE_GRAPH.graphKey
      ? { cutoff: cutoffs.decide, graphName: parts.graphName }
      : { cutoff: cutoffs.dayScoped, graphName: parts.graphName };
  } catch {
    // See the header: unparseable gets the LONGER window, and the drain owns it.
    return { cutoff: cutoffs.decide, graphName: "unparseable" };
  }
}

/**
 * One keyset page of thread ids past `after`, ascending.
 *
 * A STANDALONE FUNCTION WITH AN EXPLICIT RETURN TYPE, not an inline query, and
 * that is load-bearing: inlined, the page's inferred type and the cursor it
 * assigns to are mutually dependent, and `tsc` reports the whole expression as
 * implicitly `any` (TS7022). Naming the shape here breaks the cycle without a
 * cast — a cast would silence the compiler by asserting the very thing it could
 * not check.
 */
async function threadIdPage(
  orgId: string,
  after: string | null,
  batchSize: number
): Promise<{ threadId: string }[]> {
  return withOrg(orgId, (tx) =>
    tx.inboxCheckpoint.findMany({
      where: after === null ? { orgId } : { orgId, threadId: { gt: after } },
      distinct: ["threadId"],
      select: { threadId: true },
      orderBy: { threadId: "asc" },
      take: batchSize,
    })
  );
}

/** Reap one org's expired checkpoint threads. */
export async function reapGraphCheckpoints(
  orgId: string,
  now: Date,
  options: ReapOptions = {}
): Promise<ReapResult> {
  const clock = options.clock ?? Date.now;
  const deadlineAt = clock() + (options.budgetMs ?? CHECKPOINT_REAP_BUDGET_MS);
  const batchSize = options.batchSize ?? CHECKPOINT_REAP_BATCH;
  const cutoffs = {
    dayScoped: new Date(
      now.getTime() -
        (options.dayScopedRetentionDays ?? DAY_SCOPED_CHECKPOINT_RETENTION_DAYS) * 86_400_000
    ),
    decide: new Date(
      now.getTime() -
        (options.decideRetentionDays ?? DECIDE_CHECKPOINT_RETENTION_DAYS) * 86_400_000
    ),
  };

  const reaped: ReapedThread[] = [];
  let threadsExamined = 0;
  let checkpointsDeleted = 0;
  let writesDeleted = 0;
  let cursor: string | null = null;
  let truncated = false;

  for (;;) {
    if (clock() >= deadlineAt) {
      truncated = true;
      break;
    }
    // The keyset page: `distinct` + an ascending `threadId` cursor, the same
    // walk `drain.ts` uses. Deliberately NOT a `groupBy` carrying
    // `_max(createdAt)` — that would answer eligibility in one round trip, but
    // its result type and the cursor it feeds are mutually dependent and only a
    // cast unblocks it. One extra read per thread, on a daily cron over a
    // bounded page, is the cheaper price than an assertion nobody can check.
    const page = await threadIdPage(orgId, cursor, batchSize);
    if (page.length === 0) break;
    cursor = page[page.length - 1].threadId;

    for (const { threadId } of page) {
      if (clock() >= deadlineAt) {
        truncated = true;
        break;
      }
      threadsExamined += 1;
      const newest = await withOrg(orgId, (tx) =>
        tx.inboxCheckpoint.findFirst({
          where: { orgId, threadId },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true },
        })
      );
      // Gone between the page read and now (a concurrent drain) — nothing to do,
      // and never treat "no age" as "old enough".
      if (!newest) continue;
      const { cutoff, graphName } = cutoffFor(threadId, cutoffs);
      if (newest.createdAt.getTime() >= cutoff.getTime()) continue;

      const deleted = await withOrg(orgId, async (tx) => {
        // Writes before checkpoints, the same order the drain uses: a crash
        // between them leaves orphaned WRITES (which nothing reads without their
        // checkpoint) rather than checkpoints carrying stale pending writes.
        const writes = await tx.inboxCheckpointWrite.deleteMany({ where: { orgId, threadId } });
        const checkpoints = await tx.inboxCheckpoint.deleteMany({ where: { orgId, threadId } });
        return { writes: writes.count, checkpoints: checkpoints.count };
      });
      checkpointsDeleted += deleted.checkpoints;
      writesDeleted += deleted.writes;
      reaped.push({
        threadId,
        graphName,
        checkpointsDeleted: deleted.checkpoints,
        writesDeleted: deleted.writes,
      });
    }
    if (truncated) break;
    if (page.length < batchSize) break;
  }

  return {
    orgId,
    threadsExamined,
    threadsReaped: reaped.length,
    checkpointsDeleted,
    writesDeleted,
    truncated,
    reaped,
  };
}
