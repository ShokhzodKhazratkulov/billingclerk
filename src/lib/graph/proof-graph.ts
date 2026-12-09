import "server-only";

import {
  Annotation,
  END,
  START,
  StateGraph,
  interrupt,
  type LangGraphRunnableConfig,
} from "@langchain/langgraph";
import { PrismaCheckpointSaver } from "./checkpoint/prisma-saver";
import { graphThreadId } from "./thread-id";

/**
 * THE ASSUMPTION-PROVING GRAPH. It does no work and is wired to nothing.
 *
 * The revised plan carries one unverified assumption forward from the design
 * phase, in its own words: *"every LangGraph API claim (interrupt/Command/
 * `BaseCheckpointSaver` method set/`configurable` passthrough) is untested —
 * `@langchain/langgraph` is absent from `package.json`. R9 exists to prove
 * them, and nothing before R9 depends on them."*
 *
 * This module is the specimen those proofs run against
 * (`proof-graph.db.test.ts`). It exists so that the five claims below are
 * MEASURED against a real Postgres before any production graph is written on
 * top of them — not read out of a vendor README:
 *
 *   (a) a node re-runs FROM ITS TOP when a run resumes past an `interrupt()`;
 *   (b) `interrupt()` suspends the run and `new Command({ resume })` resumes it
 *       with that value as the `interrupt()` call's return;
 *   (c) state is persisted through the saver between steps, on a real database;
 *   (d) extra `config.configurable` keys reach node bodies untouched;
 *   (e) the graph version in the thread id partitions state — a v2 thread key
 *       can never find v1 state.
 *
 * (a) is the load-bearing one. Everything a node does BEFORE its `interrupt()`
 * happens AGAIN on resume. Any production node that books money before asking
 * the owner for approval would therefore book it twice — which is exactly why
 * the contract puts money behind the command ledger's idempotency key and not
 * behind the checkpointer.
 *
 * SIDE-EFFECT COUNTERS, AND WHY THEY LIVE IN MEMORY. Re-entry is only
 * observable through something OUTSIDE graph state, because graph state is
 * restored from the checkpoint and therefore cannot distinguish "ran once" from
 * "ran twice with the same result". A process-local counter is the smallest
 * honest witness: it counts actual executions of the node body in THIS process,
 * so a fresh instance starting from zero also proves that a resumed run rebuilt
 * itself from the database rather than from anything left in memory.
 */

export const PROOF_GRAPH_KEY = "proof";

export interface ProofSideEffects {
  /** Times the `prepare` node body executed. */
  prepare: number;
  /** Times the `gate` node body executed UP TO its `interrupt()` call. */
  gateEnter: number;
  /** Times `gate` continued PAST `interrupt()` (i.e. a resume value was available). */
  gateResumed: number;
  /** Times the `finish` node body executed. */
  finish: number;
}

/** Keyed by `configurable.proofRunId`. Process-local by design (see above). */
const sideEffects = new Map<string, ProofSideEffects>();

export function proofSideEffects(runId: string): ProofSideEffects {
  const existing = sideEffects.get(runId);
  if (existing) return existing;
  const fresh: ProofSideEffects = { prepare: 0, gateEnter: 0, gateResumed: 0, finish: 0 };
  sideEffects.set(runId, fresh);
  return fresh;
}

/** Reads the run id a node was configured with, or throws — assumption (d). */
function runIdOf(config: LangGraphRunnableConfig): string {
  const runId: unknown = config.configurable?.proofRunId;
  if (typeof runId !== "string" || runId.length === 0) {
    throw new Error("proof-graph: config.configurable.proofRunId did not reach the node body");
  }
  return runId;
}

const ProofState = Annotation.Root({
  /** Append-only breadcrumb of what ran, in order. */
  trail: Annotation<string[]>({
    reducer: (left: string[], right: string[]) => [...left, ...right],
    default: () => [],
  }),
  /** The value handed back by `Command({ resume })`. */
  approval: Annotation<string | null>({
    reducer: (_left: string | null, right: string | null) => right,
    default: () => null,
  }),
  /** `configurable.orgId` AS OBSERVED INSIDE A NODE — assumption (d). */
  orgIdSeenInNode: Annotation<string | null>({
    reducer: (_left: string | null, right: string | null) => right,
    default: () => null,
  }),
});

export type ProofStateValue = typeof ProofState.State;

const builder = new StateGraph(ProofState)
  .addNode("prepare", (_state, config: LangGraphRunnableConfig) => {
    proofSideEffects(runIdOf(config)).prepare += 1;
    return { trail: ["prepare"] };
  })
  .addNode("gate", (_state, config: LangGraphRunnableConfig) => {
    const effects = proofSideEffects(runIdOf(config));
    // BEFORE the interrupt. On resume this line runs a SECOND time — that is
    // assumption (a), and the counter is the only place it is visible.
    effects.gateEnter += 1;
    const decision = interrupt<{ question: string }, string>({
      question: "proof-graph: approve?",
    });
    // AFTER the interrupt. Reached only once a resume value exists.
    effects.gateResumed += 1;
    return { trail: [`gate:${decision}`], approval: decision };
  })
  .addNode("finish", (_state, config: LangGraphRunnableConfig) => {
    proofSideEffects(runIdOf(config)).finish += 1;
    const orgId: unknown = config.configurable?.orgId;
    return {
      trail: ["finish"],
      orgIdSeenInNode: typeof orgId === "string" ? orgId : null,
    };
  })
  .addEdge(START, "prepare")
  .addEdge("prepare", "gate")
  .addEdge("gate", "finish")
  .addEdge("finish", END);

export interface CompiledProofGraph {
  saver: PrismaCheckpointSaver;
  graph: ReturnType<typeof builder.compile>;
}

/**
 * Compile a FRESH graph + FRESH saver. Called more than once per test on
 * purpose: the second instance stands in for a new process, and it must be able
 * to resume a run the first instance abandoned using nothing but the database.
 */
export function compileProofGraph(graphVersion: string): CompiledProofGraph {
  const saver = new PrismaCheckpointSaver({ graphKey: PROOF_GRAPH_KEY, graphVersion });
  return { saver, graph: builder.compile({ checkpointer: saver }) };
}

/** The thread id for one proof run. Version-partitioned — assumption (e). */
export function proofThreadId(orgId: string, graphVersion: string, scopeKey: string): string {
  return graphThreadId({ graphVersion, orgId, graphName: PROOF_GRAPH_KEY, scopeKey });
}
