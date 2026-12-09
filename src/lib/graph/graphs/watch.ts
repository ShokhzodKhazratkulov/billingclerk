import "server-only";

import {
  Annotation,
  END,
  START,
  StateGraph,
  type LangGraphRunnableConfig,
} from "@langchain/langgraph";
import { withOrg } from "@/lib/with-org";
import {
  closeSignalWindowsInTx,
  type ClosedBucketObservation,
} from "@/lib/inbox/signals";
import { recomputeBaselinesInTx } from "@/lib/inbox/baselines";
import {
  evaluateClosedBucketAlarms,
  evaluateOperationalPipelineAlarms,
  VOLUME_ALARM_STREAM_KEYS,
} from "@/lib/inbox/pipeline-alarms";
import { PrismaCheckpointSaver } from "../checkpoint/prisma-saver";
import { invokeGraphDurably } from "../invoke";
import { WATCH_GRAPH, watchThreadId } from "./graph-ids";

/**
 * `watch@v1` — close the signal windows, then evaluate the pipeline alarms.
 *
 *     START → close → alarm → END        one thread per (org, UTC watch day)
 *
 * Both nodes call the shared watcher policy. Volume evaluation is restricted
 * to explicitly declared SLA streams; schedule and capability health comes
 * from `evaluateOperationalPipelineAlarms`.
 *
 * ============================================================================
 * THE ONE REAL DEVIATION FROM R3, AND ITS EXACT COST
 * ============================================================================
 *
 * `runInboxSignalWatch` does close → baselines → alarms inside ONE `withOrg`
 * transaction, so alarm evaluation sees the same snapshot as the close. A graph CANNOT
 * preserve that: a `withOrg` transaction may never span a graph invocation (the
 * saver opens its own transaction per checkpoint operation), so two nodes are
 * two transactions. Splitting it is the price of the graph, and the price is
 * stated rather than hidden:
 *
 *   COST: a process death in the window between `close`'s COMMIT and `alarm`'s
 *   own transaction loses THAT PASS's bucket-alarm evaluation. The buckets are
 *   already closed, so a later run will not re-close them and will not
 *   re-evaluate them.
 *
 *   AND THE SECOND WINDOW, which is the same loss reached a different way: a
 *   process that dies AFTER the checkpoint leaves this thread suspended with
 *   `alarm` pending. It is resumable — but only by another tick invoking THIS
 *   thread, and the thread is scoped to the UTC day. If no further tick runs
 *   that day (the last tick before midnight, or a deployment that is down until
 *   tomorrow), the pending `alarm` is never resumed: the next day derives a new
 *   thread. Same cost, same bound, and worth stating separately because the
 *   checkpoint's existence makes it LOOK recovered when it is not.
 *
 *   WHAT BOUNDS BOTH: (a) the window is one checkpoint write wide, and durability
 *   is pinned to `"sync"` so the checkpoint after `close` is flushed before the
 *   loop moves on; (b) a persistent drought re-fires from the NEXT bucket the
 *   next pass closes — only a single-bucket transient can be missed; (c) the
 *   schedule/capability alarms are re-derived from scratch in `alarm` every
 *   run and cannot be lost at all; and (d) the daily
 *   `/api/cron/inbox-signals` sweep still calls `runInboxSignalWatch` DIRECTLY,
 *   in one transaction — that path is kept as the fallback precisely so the
 *   atomic composition still exists somewhere.
 *
 * `alarm` RE-READS the closed buckets from `InboxSignal` rather than trusting
 * the ones carried in graph state. Graph state is a checkpoint, and a checkpoint
 * is not a receipt (`docs/INBOX_CONTRACT.md` §0): what the graph carries across
 * the boundary is a LIST OF ROW KEYS, and the values the alarms reason about are
 * read back from the committed rows. That keeps I-0 true — every node is a pure
 * derivation of Postgres rows, and destroying the checkpoints costs only
 * recomputation.
 */

export const WATCH_GRAPH_BUDGET_MS = 2_000;

interface ClosedBucketRef {
  streamKey: string;
  bucketStartIso: string;
}

const WatchState = Annotation.Root({
  /** The input channel. `{}` is NOT a legal start input: the loop throws
   *  `EmptyInputError` when an invocation produces no channel writes and is not
   *  resuming (`pregel/loop.js:722`). See `engine-graph.ts`. */
  startedAt: Annotation<string | null>({
    reducer: (_left: string | null, right: string | null) => right,
    default: () => null,
  }),
  /** ROW KEYS ONLY — never the observed counts (see the header). */
  closed: Annotation<ClosedBucketRef[]>({
    reducer: (_left: ClosedBucketRef[], right: ClosedBucketRef[]) => right,
    default: () => [],
  }),
  /** Streams whose backlog the close budget did not finish. Latency, not loss. */
  truncatedStreams: Annotation<string[]>({
    reducer: (_left: string[], right: string[]) => right,
    default: () => [],
  }),
  fired: Annotation<number>({
    reducer: (_left: number, right: number) => right,
    default: () => 0,
  }),
  resolved: Annotation<number>({
    reducer: (_left: number, right: number) => right,
    default: () => 0,
  }),
});

function requireString(config: LangGraphRunnableConfig, key: string): string {
  const value: unknown = config.configurable?.[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`watch-graph: config.configurable.${key} is required`);
  }
  return value;
}

/**
 * Re-read the rows named by `refs`, PRESERVING the order they were closed in.
 * Order is load-bearing: `evaluateClosedBucketAlarms` walks the buckets
 * chronologically so a backlog that relapses and recovers inside one pass lands
 * on the right final verdict.
 */
async function readClosedBuckets(
  tx: Parameters<typeof recomputeBaselinesInTx>[0],
  orgId: string,
  refs: readonly ClosedBucketRef[]
): Promise<ClosedBucketObservation[]> {
  if (refs.length === 0) return [];
  const byStream = new Map<string, Date[]>();
  for (const ref of refs) {
    const list = byStream.get(ref.streamKey) ?? [];
    list.push(new Date(ref.bucketStartIso));
    byStream.set(ref.streamKey, list);
  }
  const found = new Map<string, ClosedBucketObservation>();
  for (const [streamKey, starts] of byStream) {
    const rows = await tx.inboxSignal.findMany({
      where: { orgId, streamKey, bucketStart: { in: starts } },
      select: { streamKey: true, bucketStart: true, observedCount: true, observedAmountCents: true },
    });
    for (const row of rows) {
      found.set(`${row.streamKey}::${row.bucketStart.toISOString()}`, {
        streamKey: row.streamKey,
        bucketStart: row.bucketStart,
        observedCount: row.observedCount,
        observedAmountCents: row.observedAmountCents,
      });
    }
  }
  // A ref with no row is DROPPED, not defaulted: the only way a just-closed
  // bucket is missing is that something deleted it, and inventing a zero for it
  // would be a fabricated observation of absence (C-5, contract §8).
  return refs
    .map((ref) => found.get(`${ref.streamKey}::${new Date(ref.bucketStartIso).toISOString()}`))
    .filter((row): row is ClosedBucketObservation => row !== undefined);
}

const builder = new StateGraph(WatchState)
  .addNode("close", async (_state, config: LangGraphRunnableConfig) => {
    const orgId = requireString(config, "orgId");
    const now = new Date(requireString(config, "graphNow"));
    const budget: unknown = config.configurable?.closeBudgetMs;
    const result = await withOrg(orgId, (tx) =>
      closeSignalWindowsInTx(tx, orgId, now, {
        budgetMs: typeof budget === "number" ? budget : WATCH_GRAPH_BUDGET_MS,
      })
    );
    return {
      closed: result.closed.map((c) => ({
        streamKey: c.streamKey,
        bucketStartIso: c.bucketStart.toISOString(),
      })),
      truncatedStreams: result.streams.filter((s) => s.truncated).map((s) => s.streamKey),
    };
  })
  .addNode("alarm", async (state, config: LangGraphRunnableConfig) => {
    const orgId = requireString(config, "orgId");
    const now = new Date(requireString(config, "graphNow"));
    return withOrg(orgId, async (tx) => {
      const volumeRefs = state.closed.filter((ref) =>
        VOLUME_ALARM_STREAM_KEYS.has(ref.streamKey)
      );
      const closed = await readClosedBuckets(tx, orgId, volumeRefs);
      const volumeKeys = [...VOLUME_ALARM_STREAM_KEYS];
      const baselines =
        volumeKeys.length === 0
          ? []
          : await recomputeBaselinesInTx(tx, orgId, volumeKeys, now);
      const bucket = await evaluateClosedBucketAlarms(tx, orgId, now, closed, baselines);
      const operational = await evaluateOperationalPipelineAlarms(tx, orgId, now);
      return {
        fired: bucket.fired.length + operational.fired.length,
        resolved: bucket.resolved.length + operational.resolved.length,
      };
    });
  })
  .addEdge(START, "close")
  .addEdge("close", "alarm")
  .addEdge("alarm", END);

export interface RunWatchGraphInput {
  readonly orgId: string;
  readonly now: Date;
  /** Budget for the CLOSE phase only, exactly as `runInboxSignalWatch` takes it. */
  readonly closeBudgetMs?: number;
}

export interface WatchGraphOutcome {
  readonly threadId: string;
  readonly bucketsClosed: number;
  readonly truncatedStreams: readonly string[];
  readonly fired: number;
  readonly resolved: number;
}

/** Compile fresh (a later tick is a different process) and run one watch pass. */
export async function runWatchGraph(input: RunWatchGraphInput): Promise<WatchGraphOutcome> {
  const saver = new PrismaCheckpointSaver(WATCH_GRAPH);
  const graph = builder.compile({ checkpointer: saver });
  const threadId = watchThreadId(input.orgId, input.now);
  const config = {
    configurable: {
      // Session-derived: the tick's own enumerated org (see `tick-cursor.ts`),
      // never a request payload — contract §12.
      orgId: input.orgId,
      thread_id: threadId,
      graphNow: input.now.toISOString(),
      closeBudgetMs: input.closeBudgetMs ?? WATCH_GRAPH_BUDGET_MS,
    },
  };
  const snapshot = await graph.getState(config);
  const state = await invokeGraphDurably(
    graph,
    snapshot.next.length > 0 ? null : { startedAt: input.now.toISOString() },
    config
  );
  return {
    threadId,
    bucketsClosed: state.closed.length,
    truncatedStreams: state.truncatedStreams,
    fired: state.fired,
    resolved: state.resolved,
  };
}
