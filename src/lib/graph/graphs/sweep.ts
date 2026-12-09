import "server-only";

import { SWEEP_GRAPH, sweepThreadId } from "./graph-ids";
import {
  runEngineGraph,
  type EngineGraphOutcome,
  type EngineSummary,
} from "./engine-graph";

/**
 * `sweep@v1` — the recon and verify sweeps, run as a checkpointed graph.
 *
 * ONE THREAD PER (org, engine, UTC sweep day). Both sweeps are daily
 * (`schedules.ts`: `cadenceMinutes: 1440`), so the sweep day IS the run's
 * identity: a run that exhausts the tick's budget leaves the day's thread with
 * pending work, `schedules.ts` sets `nextRunAt = now`, and the NEXT tick invokes
 * the same thread and continues from the checkpoint rather than starting a new
 * conversation about the same day's work.
 *
 * THE ENGINES ARE WRAPPED, NOT RESTRUCTURED. `runReconAgent` and
 * `runVerifyAgent` are passed in as a single node's body by `tick-runners.ts`,
 * which keeps the automation-preference gate OUTSIDE the graph on purpose: a
 * tenant that switched an agent off must not even get a thread, let alone a
 * checkpoint that implies work was scheduled for it (DEFECT_LOG C-2, in the
 * polarity that costs the most trust).
 *
 * @see engine-graph.ts for the topology, the resume proof, and what the graph
 *      deliberately does NOT add.
 */

export interface RunSweepGraphInput {
  readonly orgId: string;
  /** The tick's `GraphSchedule.graphKey` — `recon-sweep` or `verify-sweep`. It
   *  is part of the SCOPE KEY, not of the graph name: one `sweep@v1` graph, two
   *  independent thread families. */
  readonly engineGraphKey: string;
  readonly now: Date;
  readonly timeboxMs: number;
  readonly agentRunId: string | null;
  /** The engine, already gated by the caller. */
  readonly engine: (ctx: {
    readonly orgId: string;
    readonly now: Date;
    readonly timeboxMs: number;
  }) => Promise<EngineSummary>;
  readonly runToken?: string;
}

export function sweepGraphThreadId(orgId: string, engineGraphKey: string, now: Date): string {
  return sweepThreadId(orgId, engineGraphKey, now);
}

export async function runSweepGraph(input: RunSweepGraphInput): Promise<EngineGraphOutcome> {
  return runEngineGraph(
    { identity: SWEEP_GRAPH, run: input.engine },
    {
      orgId: input.orgId,
      threadId: sweepThreadId(input.orgId, input.engineGraphKey, input.now),
      now: input.now,
      timeboxMs: input.timeboxMs,
      agentRunId: input.agentRunId,
      runToken: input.runToken,
    }
  );
}
