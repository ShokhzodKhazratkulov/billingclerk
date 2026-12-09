import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

let openRouterConfigured = true;
let prefs = {
  reconAgent: true,
  verifyAgent: true,
};

vi.mock("@/lib/ai/openrouter", () => ({
  isOpenRouterDocumentConfigured: () => openRouterConfigured,
}));

vi.mock("@/lib/automation-prefs", () => ({
  getAutomationPrefs: async () => prefs,
}));

import {
  evaluateCapabilityHealth,
  evaluateGmailConnections,
  evaluateGraphScheduleHealth,
  GMAIL_WATCH_LAPSE_GRACE_MS,
} from "./pipeline-health-evaluations";

const NOW = new Date("2026-08-19T12:00:00.000Z");
const OLD_ORG = new Date("2026-01-01T00:00:00.000Z");

function schedule(overrides: Record<string, unknown> = {}) {
  return {
    graphKey: "recon-sweep",
    cadenceMinutes: 1440,
    enabled: true,
    nextRunAt: new Date("2026-08-20T00:00:00.000Z"),
    lastRunAt: new Date("2026-08-19T00:00:00.000Z"),
    lastRunId: "run-1",
    leaseUntil: null,
    consecutiveFailures: 0,
    ...overrides,
  };
}

function receipt(overrides: Record<string, unknown> = {}) {
  return {
    id: "run-1",
    status: "Succeeded",
    startedAt: new Date("2026-08-19T00:00:00.000Z"),
    heartbeatAt: null,
    finishedAt: new Date("2026-08-19T00:01:00.000Z"),
    errorCode: null,
    budgetExhausted: false,
    ...overrides,
  };
}

function txFixture(input: {
  schedules?: ReturnType<typeof schedule>[];
  receipts?: ReturnType<typeof receipt>[];
} = {}): Prisma.TransactionClient {
  return {
    organization: { findUnique: vi.fn(async () => ({ createdAt: OLD_ORG })) },
    graphSchedule: {
      findMany: vi.fn(async () => input.schedules ?? [schedule()]),
      findUnique: vi.fn(async () => null),
    },
    agentRun: { findMany: vi.fn(async () => input.receipts ?? [receipt()]) },
  } as unknown as Prisma.TransactionClient;
}

beforeEach(() => {
  openRouterConfigured = true;
  prefs = {
    reconAgent: true,
    verifyAgent: true,
  };
  vi.stubEnv("INBOX_INTELLIGENCE_ENABLED", "on");
});

afterEach(() => vi.unstubAllEnvs());

describe("evaluateGraphScheduleHealth", () => {
  it("resolves a current schedule only when its receipt is observed", async () => {
    const results = await evaluateGraphScheduleHealth(txFixture(), "org-1", NOW);
    expect(results.find((result) => result.streamKey === "graph_schedule.recon-sweep"))
      .toMatchObject({ verdict: "resolve", detail: { reason: "receipt_observed" } });
  });

  it("fires when a schedule is more than one cadence overdue", async () => {
    const results = await evaluateGraphScheduleHealth(
      txFixture({
        schedules: [schedule({ nextRunAt: new Date("2026-08-17T00:00:00.000Z") })],
      }),
      "org-1",
      NOW
    );
    expect(results.find((result) => result.streamKey === "graph_schedule.recon-sweep"))
      .toMatchObject({ verdict: "fire", detail: { reason: "schedule_overdue" } });
  });

  it("rejects a lastRunId whose AgentRun receipt is missing", async () => {
    const results = await evaluateGraphScheduleHealth(
      txFixture({ receipts: [] }),
      "org-1",
      NOW
    );
    expect(results.find((result) => result.streamKey === "graph_schedule.recon-sweep"))
      .toMatchObject({ verdict: "fire", detail: { reason: "receipt_row_missing" } });
  });

  it("resolves rather than pages when the tenant disabled the automation", async () => {
    prefs = { ...prefs, reconAgent: false };
    const results = await evaluateGraphScheduleHealth(txFixture(), "org-1", NOW);
    expect(results.find((result) => result.streamKey === "graph_schedule.recon-sweep"))
      .toMatchObject({ verdict: "resolve", resolveOutcomeCode: "schedule_disabled" });
  });

  it("surfaces a build that cannot run the persisted graph key", async () => {
    const results = await evaluateGraphScheduleHealth(
      txFixture({ receipts: [receipt({ status: "Skipped", errorCode: "unknown_graph_key" })] }),
      "org-1",
      NOW
    );
    expect(results.find((result) => result.streamKey === "graph_schedule.recon-sweep"))
      .toMatchObject({ verdict: "fire", detail: { reason: "unknown_graph_key" } });
  });
});

describe("evaluateCapabilityHealth", () => {
  it("fires the OpenRouter alarm without inspecting retired mailbox credentials", async () => {
    openRouterConfigured = false;
    const results = await evaluateCapabilityHealth();

    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          streamKey: "capability.openrouter",
          alarmType: "unconfigured",
          verdict: "fire",
        }),
      ])
    );
    expect(results).toHaveLength(1);
  });
});

describe("evaluateGmailConnections — a mailbox that can no longer be read is a card", () => {
  const box = (overrides: Record<string, unknown> = {}) => ({
    emailAddress: "jkxlogistics@gmail.com",
    status: "Active",
    lastSyncAt: new Date("2026-08-19T11:00:00.000Z"),
    lastErrorCode: null,
    lastErrorAt: null,
    watchExpiresAt: new Date("2026-08-25T00:00:00.000Z"),
    ...overrides,
  });

  it("fires on the measured outage: ReauthRequired after oauth_invalid_grant", () => {
    const e = evaluateGmailConnections(
      [box({ status: "ReauthRequired", lastErrorCode: "oauth_invalid_grant", lastErrorAt: new Date("2026-08-27T21:19:21.732Z") })],
      NOW
    );
    expect(e).toMatchObject({ streamKey: "capability.gmail", alarmType: "unconfigured", verdict: "fire" });
    expect(e.detail.mailboxes).toEqual([
      expect.objectContaining({ emailAddress: "jkxlogistics@gmail.com", status: "ReauthRequired", lastErrorCode: "oauth_invalid_grant" }),
    ]);
  });

  it("fires on an Error connection and on an Active one whose push watch lapsed past the grace", () => {
    expect(evaluateGmailConnections([box({ status: "Error" })], NOW).verdict).toBe("fire");
    const lapsed = evaluateGmailConnections(
      [box({ watchExpiresAt: new Date(NOW.getTime() - GMAIL_WATCH_LAPSE_GRACE_MS - 1) })],
      NOW
    );
    expect(lapsed.verdict).toBe("fire");
    expect(lapsed.detail.mailboxes).toEqual([expect.objectContaining({ status: "WatchLapsed" })]);
  });

  it("does not page inside the renewal grace window", () => {
    const inGrace = evaluateGmailConnections([box({ watchExpiresAt: new Date(NOW.getTime() - GMAIL_WATCH_LAPSE_GRACE_MS + 60_000) })], NOW);
    expect(inGrace.verdict).toBe("resolve");
  });

  it("a healthy mailbox resolves; a deliberately disconnected one is not an alarm", () => {
    expect(evaluateGmailConnections([box()], NOW)).toMatchObject({ verdict: "resolve", resolveOutcomeCode: "capability_configured" });
    expect(evaluateGmailConnections([box({ status: "Revoked" })], NOW)).toMatchObject({ verdict: "resolve", resolveOutcomeCode: "capability_disabled" });
    expect(evaluateGmailConnections([], NOW)).toMatchObject({ verdict: "resolve", resolveOutcomeCode: "capability_disabled" });
  });

  it("one broken mailbox fires even beside a healthy one; a grant mid-setup holds", () => {
    expect(evaluateGmailConnections([box(), box({ emailAddress: "billing@example.com", status: "ReauthRequired" })], NOW).verdict).toBe("fire");
    expect(evaluateGmailConnections([box({ status: "Connecting" })], NOW).verdict).toBe("hold");
  });
});
