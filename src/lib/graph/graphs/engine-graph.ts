import "server-only";

import {
  Annotation,
  END,
  START,
  StateGraph,
  type LangGraphRunnableConfig,
} from "@langchain/langgraph";
import { withOrg } from "@/lib/with-org";
import { PrismaCheckpointSaver } from "../checkpoint/prisma-saver";
import { invokeGraphDurably } from "../invoke";
import type { GraphIdentity } from "./graph-ids";

/**
 * THE TWO-NODE ENGINE TOPOLOGY used by `sweep@v1`.
 *
 *     START → bind → run → END
 *
 * The engine is injected so recon and verification share one checkpointed topology.
 *
 * ── WHAT THE GRAPH ADDS OVER CALLING THE ENGINE DIRECTLY ────────────────────
 *
 * 1. CHECKPOINTED RESUME. `bind` and `run` are separate supersteps, so the
 *    checkpoint written after `bind` is a durable "this thread got that far".
 *    When a run is abandoned mid-`run` — which is exactly what the tick's budget
 *    path does (`tick.ts` rule 3: it stops WAITING, it cannot cancel) — the next
 *    tick invokes the SAME thread, `getState().next` is `["run"]`, and the graph
 *    resumes there instead of re-executing `bind`. Measured in
 *    `graphs.db.test.ts` with a process-local counter, which is the only witness
 *    that can tell "ran once" from "ran twice with the same result".
 *
 * 2. UNIFORM `AgentRun` TELEMETRY. `bind` stamps this thread id onto the
 *    `AgentRun` row the tick already opened (`AgentRun.threadId`, the column
 *    R5 added for exactly this and left inert). It does NOT open a second
 *    `AgentRun` row: health is measured from those rows
 *    (`docs/INBOX_CONTRACT.md` §8) and a second row per run would inflate every
 *    liveness count the drought watcher reads.
 *
 * ── WHAT IT DOES NOT ADD, STATED SO NOBODY OVERREADS IT ─────────────────────
 *
 * IT DOES NOT MAKE THE ENGINE RESUMABLE. The engines are single opaque calls;
 * `runReconAgent` and `runVerifyAgent` re-run from their own top. What resumes is the GRAPH — the work
 * before the engine node is not repeated, and the engines' own internal idempotence makes
 * re-running the engine node safe. `timeboxMs` is passed to the spec's `run`
 * because the value is real and the spec may one day honour it; no engine does
 * today, and the tick still enforces the box from the OUTSIDE by racing a timer.
 *
 * I-0: neither node holds business state across a suspension. `bind`'s output is
 * an id already on a row; `run`'s output is a summary of an engine call that
 * wrote its own rows. Destroying every checkpoint on this thread costs one
 * re-execution of the engine, never a lost fact.
 */

/** Bounded, JSON-safe summary of an engine call — never a payload or a trace. */
export type EngineSummary = Record<string, number | string | boolean | null>;

export interface EngineGraphSpec {
  readonly identity: GraphIdentity;
  /** The engine call itself, injected by the caller that already owns the
   *  automation-preference and tenancy gates (`tick-runners.ts`). */
  readonly run: (ctx: {
    readonly orgId: string;
    readonly now: Date;
    readonly timeboxMs: number;
  }) => Promise<EngineSummary>;
}

/**
 * PROCESS-LOCAL EXECUTION COUNTERS, RECORDED ONLY WHEN ASKED FOR.
 *
 * Re-entry is observable only from OUTSIDE graph state: state is restored from
 * the checkpoint, so it cannot distinguish "ran once" from "ran twice with the
 * same result" (`proof-graph.ts` makes the same argument). A caller that wants
 * the witness passes `runToken`; production passes nothing and this map stays
 * empty, so it is not an unbounded per-run leak in a long-lived process.
 */
export interface EngineGraphCounters {
  bind: number;
  run: number;
}

const COUNTERS = new Map<string, EngineGraphCounters>();

export function engineGraphCounters(runToken: string): EngineGraphCounters {
  const existing = COUNTERS.get(runToken);
  if (existing) return existing;
  const fresh: EngineGraphCounters = { bind: 0, run: 0 };
  COUNTERS.set(runToken, fresh);
  return fresh;
}

function count(config: LangGraphRunnableConfig, node: "bind" | "run"): void {
  const token: unknown = config.configurable?.graphRunToken;
  if (typeof token === "string" && token.length > 0) engineGraphCounters(token)[node] += 1;
}

function requireString(config: LangGraphRunnableConfig, key: string): string {
  const value: unknown = config.configurable?.[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`engine-graph: config.configurable.${key} is required`);
  }
  return value;
}

const EngineState = Annotation.Root({
  /**
   * THE INPUT CHANNEL, AND IT IS NOT DECORATIVE — MEASURED IN THE LIBRARY.
   * `PregelLoop._first` throws `EmptyInputError` when an invocation's input
   * produces no channel writes and the run is not resuming
   * (`node_modules/@langchain/langgraph/dist/pregel/loop.js:722`), so `{}` is not
   * a legal "just start" input. A fresh run therefore writes the instant it
   * started, which is also the most useful thing a checkpoint could carry about
   * why this thread exists.
   */
  startedAt: Annotation<string | null>({
    reducer: (_left: string | null, right: string | null) => right,
    default: () => null,
  }),
  /** `AgentRun.id` this thread was stamped onto, or null when the tick's
   *  telemetry write had itself failed (`startAgentRun` returns null and never
   *  throws — a run must not be lost because health could not be recorded). */
  boundRunId: Annotation<string | null>({
    reducer: (_left: string | null, right: string | null) => right,
    default: () => null,
  }),
  /** Did the engine node complete in this thread? */
  ran: Annotation<boolean>({
    reducer: (_left: boolean, right: boolean) => right,
    default: () => false,
  }),
  summary: Annotation<EngineSummary | null>({
    reducer: (_left: EngineSummary | null, right: EngineSummary | null) => right,
    default: () => null,
  }),
});

/**
 * Stamp a thread id onto the `AgentRun` row the tick opened.
 *
 * Guarded on `threadId: null` so a second stamp cannot re-point a run row that
 * already names a thread; a count of 0 is therefore normal, not a failure.
 * Nothing here may fail the sweep — telemetry never fails the work it observes.
 */
async function bindAgentRunThread(
  orgId: string,
  agentRunId: string,
  threadId: string
): Promise<void> {
  await withOrg(orgId, (tx) =>
    tx.agentRun.updateMany({ where: { orgId, id: agentRunId, threadId: null }, data: { threadId } })
  );
}

function buildEngineGraph(spec: EngineGraphSpec) {
  return new StateGraph(EngineState)
    .addNode("bind", async (_state, config: LangGraphRunnableConfig) => {
      count(config, "bind");
      const orgId = requireString(config, "orgId");
      const threadId = requireString(config, "thread_id");
      const agentRunId: unknown = config.configurable?.agentRunId;
      if (typeof agentRunId !== "string" || agentRunId.length === 0) return { boundRunId: null };
      await bindAgentRunThread(orgId, agentRunId, threadId);
      return { boundRunId: agentRunId };
    })
    .addNode("run", async (_state, config: LangGraphRunnableConfig) => {
      count(config, "run");
      const orgId = requireString(config, "orgId");
      const nowIso = requireString(config, "graphNow");
      const timeboxMs: unknown = config.configurable?.timeboxMs;
      const summary = await spec.run({
        orgId,
        now: new Date(nowIso),
        timeboxMs: typeof timeboxMs === "number" ? timeboxMs : 0,
      });
      return { ran: true, summary };
    })
    .addEdge(START, "bind")
    .addEdge("bind", "run")
    .addEdge("run", END);
}

export interface EngineGraphInput {
  readonly orgId: string;
  readonly threadId: string;
  /** The tick's frozen instant. */
  readonly now: Date;
  readonly timeboxMs: number;
  /** `AgentRun.id` opened by the tick for this run, or null. */
  readonly agentRunId: string | null;
  /** Test-only witness token — see `engineGraphCounters`. */
  readonly runToken?: string;
}

export interface EngineGraphOutcome {
  readonly threadId: string;
  /** True when this invocation continued a thread that had pending work rather
   *  than starting one — the observable half of "the budget path resumed". */
  readonly resumed: boolean;
  readonly ran: boolean;
  readonly summary: EngineSummary | null;
}

/**
 * Compile a FRESH graph + FRESH saver and run one pass on `threadId`.
 *
 * FRESH ON PURPOSE (the `compileProofGraph` precedent): the next tick is a
 * different process, so nothing may depend on an in-memory graph surviving. A
 * resume must be reconstructible from Postgres alone.
 *
 * ⚠️ THIS FUNCTION MUST NOT BE CALLED INSIDE A `withOrg` TRANSACTION. The saver
 * opens its own transaction per checkpoint operation (`prisma-saver.ts`'s
 * nesting warning); running a graph inside an outer interactive transaction
 * would nest them on the pool. `tick.ts` already runs every engine outside every
 * tick-owned transaction, which is what makes this safe.
 */
export async function runEngineGraph(
  spec: EngineGraphSpec,
  input: EngineGraphInput
): Promise<EngineGraphOutcome> {
  const saver = new PrismaCheckpointSaver(spec.identity);
  const graph = buildEngineGraph(spec).compile({ checkpointer: saver });
  const config = {
    configurable: {
      // SESSION-DERIVED ORG, NEVER PAYLOAD-DERIVED (contract §12): the caller's
      // own org context is passed straight through, and the saver asserts it
      // against the thread id's `org:` prefix on every statement.
      orgId: input.orgId,
      thread_id: input.threadId,
      agentRunId: input.agentRunId,
      graphNow: input.now.toISOString(),
      timeboxMs: input.timeboxMs,
      ...(input.runToken ? { graphRunToken: input.runToken } : {}),
    },
  };

  // `next` is non-empty exactly when this thread has work the last invocation
  // did not finish. Resuming takes `null` input, which is what makes the loop's
  // `isResuming` true (loop.js:191-203) and continues the pending task; passing
  // a fresh input instead would enqueue a SECOND start on a mid-flight thread.
  const snapshot = await graph.getState(config);
  const resuming = snapshot.next.length > 0;

  // ── THE RESUMED TICK'S OWN TELEMETRY ROW (R10 review, LOW) ────────────────
  // `bind` is what normally stamps the thread — and on a resume it does NOT run,
  // because its result came out of the checkpoint. But the TICK opens a BRAND
  // NEW `AgentRun` row for every claimed schedule, so the resuming run's row
  // would keep `threadId: null` forever: the one run that most needs joining to
  // its thread (it is the continuation of a run that ran out of budget) would be
  // the one row that cannot be. The runner knows the thread it is about to
  // invoke, so it stamps it here. Same guarded write, same never-fatal contract.
  if (resuming && input.agentRunId) {
    await bindAgentRunThread(input.orgId, input.agentRunId, input.threadId);
  }

  const state = await invokeGraphDurably(
    graph,
    resuming ? null : { startedAt: input.now.toISOString() },
    config
  );

  return {
    threadId: input.threadId,
    resumed: resuming,
    ran: state.ran === true,
    summary: state.summary ?? null,
  };
}
