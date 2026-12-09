import "server-only";

/**
 * THE GRAPH IDENTITY TABLE — every production graph's `(graphKey, graphVersion)`
 * and the ONE function that builds each one's thread id.
 *
 * WHY IT IS ITS OWN MODULE, AND WHY IT IMPORTS NO LANGGRAPH. Callers need a
 * graph's identity without needing the graph itself:
 *
 *   `src/lib/inbox/tick-runners.ts`   builds the thread id it is about to run,
 *   `src/lib/inbox/executor-local.ts` asks "does this item have a decide thread?",
 *   `src/lib/graph/graphs/drain.ts`   enumerates threads by `(graphKey, version)`,
 *   `src/lib/inbox/pipeline-alarms.ts` stamps an item's `threadId` column.
 *
 * If those reached for the graph modules, a module-scope import would drag
 * `@langchain/langgraph` (and, through the compiled graphs, the billing-check
 * engines) into the tick, the executor and the alarm producer — DEFECT_LOG C-21
 * verbatim, which has bitten this repo twice. Identity is cheap and constant; the
 * graph bodies are reached through CALL-TIME dynamic imports only.
 *
 * ── THE SCOPE KEY IS THE UNIT OF WORK, AND IT IS A DECISION EACH TIME ────────
 *
 * `thread-id.ts` fixes the shape (`v{version}|org:{org}|g:{name}|k:{scope}`); what
 * the scope key MEANS per graph is fixed here, because two callers deriving the
 * same thread differently is the failure that makes a resume silently start over:
 *
 *   sweep   `{graphKey}:{sweepDay}`  one thread per engine per UTC day, so a
 *                                    budget-exhausted run resumes on the NEXT
 *                                    tick from the checkpoint it reached.
 *   watch   `watch:{day}`            one thread per org per UTC day.
 *   decide  `item:{itemId}`          one thread per InboxItem, forever.
 *   enrich  `item:{itemId}`          one advisory judgment thread per item.
 *
 * DAY GRANULARITY GOES THROUGH `date-utils.ts` (`toDayStringUTC`), never a
 * hand-rolled `toISOString().slice(0, 10)`: the repo has one owner for date-day
 * math and a second implementation is how two callers end up on different days
 * across a DST-shaped boundary.
 */

import { toDayStringUTC } from "@/lib/date-utils";
import { graphThreadId } from "../thread-id";

/**
 * A graph's stable identity. `graphVersion` is the FIRST segment of every thread
 * id it writes, so bumping it makes a redeployed graph structurally unable to
 * read state it did not write (`thread-id.ts`, `prisma/schema.prisma`).
 */
export interface GraphIdentity {
  readonly graphKey: string;
  readonly graphVersion: string;
}

export const SWEEP_GRAPH: GraphIdentity = { graphKey: "sweep", graphVersion: "1.0.0" };
export const WATCH_GRAPH: GraphIdentity = { graphKey: "watch", graphVersion: "1.0.0" };
export const DECIDE_GRAPH: GraphIdentity = { graphKey: "decide", graphVersion: "1.0.0" };
export const ENRICH_GRAPH: GraphIdentity = { graphKey: "enrich", graphVersion: "1.0.0" };

/** Every production graph, for the drain's enumeration. */
export const PRODUCTION_GRAPHS: readonly GraphIdentity[] = [
  SWEEP_GRAPH,
  WATCH_GRAPH,
  DECIDE_GRAPH,
  ENRICH_GRAPH,
];

/** Compatibility name retained for R10-era callers. */
export const R10_GRAPHS = PRODUCTION_GRAPHS;

/** `sweep@v1`: one thread per (org, engine, UTC sweep day). */
export function sweepThreadId(orgId: string, engineGraphKey: string, now: Date): string {
  return graphThreadId({
    graphVersion: SWEEP_GRAPH.graphVersion,
    graphName: SWEEP_GRAPH.graphKey,
    orgId,
    scopeKey: `${engineGraphKey}:${toDayStringUTC(now)}`,
  });
}

/** `watch@v1`: one thread per (org, UTC watch day). */
export function watchThreadId(orgId: string, now: Date): string {
  return graphThreadId({
    graphVersion: WATCH_GRAPH.graphVersion,
    graphName: WATCH_GRAPH.graphKey,
    orgId,
    scopeKey: `watch:${toDayStringUTC(now)}`,
  });
}

/**
 * `decide@v1`: one thread per InboxItem, for the life of the item.
 *
 * This is the value R3's producers write into `InboxItem.threadId` — the column
 * whose schema comment still describes the pre-R10 placeholder shape
 * `v1:<orgId>:item:<id>`, which `parseGraphThreadId` REFUSES (see `thread-id.ts`'s
 * divergence note). R10 moves the producers onto this function so the string on
 * the row is the string the saver will actually accept.
 */
export function decideThreadId(orgId: string, itemId: string): string {
  return graphThreadId({
    graphVersion: DECIDE_GRAPH.graphVersion,
    graphName: DECIDE_GRAPH.graphKey,
    orgId,
    scopeKey: `item:${itemId}`,
  });
}

/** `enrich@v1`: one display-only judgment thread per InboxItem. */
export function enrichThreadId(orgId: string, itemId: string): string {
  return graphThreadId({
    graphVersion: ENRICH_GRAPH.graphVersion,
    graphName: ENRICH_GRAPH.graphKey,
    orgId,
    scopeKey: `item:${itemId}`,
  });
}

/** The scope key of a decide thread, or `null` — used by the drain to get from a
 *  stored thread id back to the item it belongs to without re-deriving strings. */
export function itemIdFromDecideScopeKey(scopeKey: string): string | null {
  const prefix = "item:";
  if (!scopeKey.startsWith(prefix)) return null;
  const id = scopeKey.slice(prefix.length);
  return id.length > 0 ? id : null;
}
