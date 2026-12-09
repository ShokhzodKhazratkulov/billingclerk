import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `AgentRun` telemetry.
 *
 * This module had NO test of its own before 2026-08 — its only coverage was
 * three incidental assertions in `verify-agent/projection-wiring.test.ts`,
 * which exercise the happy path through a caller. What that left unpinned is
 * the entire reason the module is written the way it is: FAILING TELEMETRY
 * NEVER FAILS THE RUN. Every assertion below is about a failure mode.
 */
const captureError = vi.fn();
vi.mock("@/lib/observe", () => ({ captureError: (...args: unknown[]) => captureError(...args) }));

interface RunRow {
  id: string;
  orgId: string;
  agent: string;
  trigger: string;
  status: string;
  startedAt: Date;
  finishedAt: Date | null;
  heartbeatAt: Date;
  errorCode: string | null;
  correlationId: string | null;
}

let runs: RunRow[] = [];
let seq = 0;
let createShouldThrow: Error | null = null;
let updateShouldThrow: Error | null = null;

const fakeTx = {
  agentRun: {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      if (createShouldThrow !== null) throw createShouldThrow;
      const row = { id: `run_${(seq += 1)}`, finishedAt: null, errorCode: null, ...data } as RunRow;
      runs.push(row);
      return { id: row.id };
    },
    updateMany: async ({
      where,
      data,
    }: {
      where: { orgId: string; id: string; status: string };
      data: Record<string, unknown>;
    }) => {
      if (updateShouldThrow !== null) throw updateShouldThrow;
      let count = 0;
      for (const row of runs) {
        if (row.orgId === where.orgId && row.id === where.id && row.status === where.status) {
          Object.assign(row, data);
          count += 1;
        }
      }
      return { count };
    },
  },
};

vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => fn(fakeTx),
}));

import { boundedAgentRunErrorCode, finishAgentRun, startAgentRun } from "./agent-run";

const NOW = new Date("2026-08-04T12:00:00.000Z");
const LATER = new Date("2026-08-04T12:05:00.000Z");

beforeEach(() => {
  runs = [];
  seq = 0;
  createShouldThrow = null;
  updateShouldThrow = null;
  captureError.mockClear();
});

describe("startAgentRun", () => {
  it("opens a Running row with the caller's frozen instant", async () => {
    const id = await startAgentRun({ orgId: "org1", agent: "money-verify", trigger: "cron", now: NOW });
    expect(id).toBe("run_1");
    expect(runs[0]).toMatchObject({
      orgId: "org1",
      agent: "money-verify",
      trigger: "cron",
      status: "Running",
      startedAt: NOW,
      heartbeatAt: NOW,
      correlationId: null,
    });
  });

  it("returns null and reports, rather than throwing, when telemetry cannot be written", async () => {
    createShouldThrow = new Error("connection reset");
    const id = await startAgentRun({ orgId: "org1", agent: "money-verify", trigger: "cron", now: NOW });
    expect(id).toBeNull();
    expect(captureError).toHaveBeenCalledTimes(1);
    expect(captureError.mock.calls[0][1].scope).toBe("needs-attention.agentRun.start");
  });
});

describe("finishAgentRun", () => {
  it("closes the run with its terminal status", async () => {
    const id = await startAgentRun({ orgId: "org1", agent: "a", trigger: "manual", now: NOW });
    await finishAgentRun({ orgId: "org1", runId: id, status: "Succeeded", now: LATER });
    expect(runs[0]).toMatchObject({ status: "Succeeded", finishedAt: LATER, heartbeatAt: LATER });
  });

  it("is a no-op for the null id startAgentRun returns on failure", async () => {
    await finishAgentRun({ orgId: "org1", runId: null, status: "Failed", now: LATER });
    expect(runs).toHaveLength(0);
    expect(captureError).not.toHaveBeenCalled();
  });

  it("cannot rewrite an already-terminal row (guarded on status: Running)", async () => {
    const id = await startAgentRun({ orgId: "org1", agent: "a", trigger: "cron", now: NOW });
    await finishAgentRun({ orgId: "org1", runId: id, status: "Succeeded", now: LATER });
    await finishAgentRun({ orgId: "org1", runId: id, status: "Failed", now: LATER, errorCode: "boom" });
    expect(runs[0].status).toBe("Succeeded");
    expect(runs[0].errorCode).toBeNull();
  });

  it("swallows its own write failure — and LEAVES THE ROW Running (module header exception 2)", async () => {
    const id = await startAgentRun({ orgId: "org1", agent: "a", trigger: "cron", now: NOW });
    updateShouldThrow = new Error("connection reset");
    await expect(
      finishAgentRun({ orgId: "org1", runId: id, status: "Succeeded", now: LATER })
    ).resolves.toBeUndefined();

    // THIS IS THE DOCUMENTED, PERMANENT CONSEQUENCE. Nothing repairs the row:
    // the guarded updateMany needs a caller and that caller is gone. Health
    // derivation must read a Running row with a stale heartbeat as UNKNOWN —
    // not crashed (which fabricates a terminal attempt nobody observed) and not
    // running (which makes a dead agent look alive).
    expect(runs[0].status).toBe("Running");
    expect(runs[0].finishedAt).toBeNull();
    expect(runs[0].heartbeatAt).toEqual(NOW);
    expect(captureError.mock.calls[0][1].scope).toBe("needs-attention.agentRun.finish");
  });

  it("does not touch another tenant's run row", async () => {
    const id = await startAgentRun({ orgId: "org1", agent: "a", trigger: "cron", now: NOW });
    await finishAgentRun({ orgId: "orgOTHER", runId: id, status: "Failed", now: LATER });
    expect(runs[0].status).toBe("Running");
  });
});

describe("boundedAgentRunErrorCode — plan §6.3 forbids traces in this table", () => {
  it("prefers a short error code", () => {
    expect(boundedAgentRunErrorCode(Object.assign(new Error("x"), { code: "P2002" }))).toBe("P2002");
  });

  it("falls back to a short Error name", () => {
    expect(boundedAgentRunErrorCode(new TypeError("x"))).toBe("TypeError");
  });

  it("collapses anything unbounded to 'error'", () => {
    expect(boundedAgentRunErrorCode(Object.assign(new Error("x"), { code: "y".repeat(64) }))).toBe(
      "Error"
    );
    expect(boundedAgentRunErrorCode("a raw string")).toBe("error");
    expect(boundedAgentRunErrorCode(null)).toBe("error");
    expect(boundedAgentRunErrorCode({ code: 500 })).toBe("error");
  });

  it("never returns the message (which could carry a provider body)", () => {
    const err = new Error("SMTP said: 550 5.7.1 <secret@customer.com> blocked");
    expect(boundedAgentRunErrorCode(err)).toBe("Error");
  });
});
