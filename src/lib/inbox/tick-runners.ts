/**
 * WHAT EACH `graphKey` ACTUALLY RUNS — the tick's engine table.
 *
 * Split out of `./tick.ts` so the orchestration (leases, budgets, fairness,
 * telemetry) can be tested against a real database with INJECTED fakes, without
 * dragging the recon/verify engines into the test process. `tick.ts`
 * imports only the TYPES from here; the map itself is reached through a
 * function, and each engine through a CALL-TIME dynamic import.
 *
 * WHY DYNAMIC IMPORT (DEFECT_LOG C-21, which has bitten twice). A static
 * module-scope import of a specialist engine closes an engine → projection →
 * registry cycle whose failure mode is order-dependent and invisible to tsc.
 * The repo's own eslint rule forces the same shape on the needs-attention
 * handlers.
 *
 * AUTOMATION PREFERENCES ARE RE-CHECKED HERE, per org, exactly as the existing
 * `/api/cron/{recon-agent,verify-agent}` routes check them. A
 * tenant that switched an agent off must not have it switched back on by a new
 * driver — that would be DEFECT_LOG C-2 (a control the UI draws but the server
 * ignores) with the polarity that costs the most trust.
 *
 * ── R10: THE ENGINES NOW RUN INSIDE A GRAPH, AND THE GATES DO NOT ───────────
 *
 * Each engine call below is wrapped by the `sweep@v1` LangGraph invoked through `invokeGraphDurably`,
 * which pins `durability: "sync"` — the contract term every graph invocation in
 * this repo is bound by (`docs/INBOX_CONTRACT.md` §12).
 *
 * EVERY GATE STAYS OUTSIDE THE GRAPH. An automation-preference refusal must leave no trace of scheduled work. A
 *     skipped run that still created a thread and a checkpoint would be a
 *     tenant's "off" switch producing rows.
 * So the gates return `skipped` before a graph exists, exactly as before.
 *
 * ORG PROVENANCE (contract §12: `configurable.orgId` may never come from a
 * payload). `ctx.orgId` is the tick's own enumerated tenant — `tick.ts` walks
 * `selectOrgPage`'s keyset over `Organization` and claims a `GraphSchedule` row
 * under `withOrg(orgId, …)` before this runner is called. `/api/cron/tick`
 * accepts no org parameter of any kind; there is no request body to launder one
 * in from.
 */
import "server-only";

import type { InboxGraphKey } from "./schedules";

/** The outcome of one engine invocation, as the tick needs to record it. */
export interface InboxRunnerResult {
  /** "ran" → `AgentRun` Succeeded; "skipped" → `AgentRun` Skipped (the run was
   *  correctly not performed, which is NOT a failure and NOT a success). */
  readonly status: "ran" | "skipped";
  /** A bounded reason, stored in `AgentRun.errorCode` for a skip so the row can
   *  answer "why did nothing happen?" without a log dive. */
  readonly reason?: string;
  /** Free-form counts for the route's JSON response only — never persisted. */
  readonly detail?: Record<string, number | string | boolean | null>;
}

export interface InboxRunnerContext {
  readonly orgId: string;
  readonly graphKey: InboxGraphKey;
  /** The tick's frozen instant. */
  readonly now: Date;
  /** How much wall clock this run was allotted. Passed for the engines that can
   *  honour it; today none can, and `tick.ts` enforces the box from the OUTSIDE
   *  by racing a timer — see its header for what that does and does not stop. */
  readonly timeboxMs: number;
  /** R10 — the `AgentRun` row the tick opened for THIS run, so the graph can
   *  stamp its thread id onto it (`AgentRun.threadId`). `null` when the
   *  telemetry write itself failed: `startAgentRun` returns null rather than
   *  throwing, because a run must never be lost because health could not be
   *  recorded. A graph handed `null` simply binds nothing. */
  readonly agentRunId: string | null;
}

export type InboxRunner = (ctx: InboxRunnerContext) => Promise<InboxRunnerResult>;

export type InboxRunnerMap = Readonly<Record<InboxGraphKey, InboxRunner>>;

const DEFAULT_RUNNERS: InboxRunnerMap = {
  "recon-sweep": async ({ orgId, graphKey, now, timeboxMs, agentRunId }) => {
    const { automationEnabled } = await import("@/lib/automation-prefs");
    if (!(await automationEnabled(orgId, "reconAgent"))) {
      return { status: "skipped", reason: "automation_disabled" };
    }
    // Leave time for the graph checkpoint and schedule receipt after the AI
    // tail stops. The adjudicator turns this into a per-call abort timeout.
    const adjudicationDeadlineAt =
      Date.now() + Math.max(0, timeboxMs - 2_000);
    const { runSweepGraph } = await import("@/lib/graph/graphs/sweep");
    const outcome = await runSweepGraph({
      orgId,
      engineGraphKey: graphKey,
      now,
      timeboxMs,
      agentRunId,
      engine: async () => {
        const { runReconAgent } = await import("@/lib/recon-agent/run");
        const result = await runReconAgent(orgId, "cron", {
          adjudicationDeadlineAt,
        });
        return {
          matched: result.matched,
          created: result.created,
          expired: result.expired,
          openTotal: result.openTotal,
        };
      },
    });
    return { status: "ran", detail: { ...(outcome.summary ?? {}), resumed: outcome.resumed } };
  },

  "verify-sweep": async ({ orgId, graphKey, now, timeboxMs, agentRunId }) => {
    const { automationEnabled } = await import("@/lib/automation-prefs");
    if (!(await automationEnabled(orgId, "verifyAgent"))) {
      return { status: "skipped", reason: "automation_disabled" };
    }
    const { runSweepGraph } = await import("@/lib/graph/graphs/sweep");
    const outcome = await runSweepGraph({
      orgId,
      engineGraphKey: graphKey,
      now,
      timeboxMs,
      agentRunId,
      engine: async () => {
        const { runVerifyAgent } = await import("@/lib/verify-agent/run");
        const result = await runVerifyAgent(orgId, "cron");
        return {
          created: result.created,
          expired: result.expired,
          openTotal: result.openTotal,
        };
      },
    });
    return { status: "ran", detail: { ...(outcome.summary ?? {}), resumed: outcome.resumed } };
  },
};

/** The production engine table. A seam, not a setting: tests pass their own map
 *  to `runInboxTick`, and nothing else may substitute this one at runtime. */
export function defaultInboxRunners(): InboxRunnerMap {
  return DEFAULT_RUNNERS;
}
