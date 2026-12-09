import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type RunResult = {
  orgId: string;
  matched: number;
  expired: number;
  created: number;
  sourceUnavailable: number;
  sourceUnavailableClosed: number;
  sourceUnavailableDeferred: number;
  noiseExpired: number;
  refetchExpired: number;
  aiSuggested: number;
  aiFailures: number;
  openTotal: number;
};

type MonitoredExecution = {
  result: Response;
  summary: Readonly<
    Record<string, string | number | boolean | null | undefined>
  >;
  failed?: boolean;
};

const mocks = vi.hoisted(() => ({
  auth: true,
  findOrganizations: vi.fn<() => Promise<Array<{ id: string }>>>(),
  runReconAgent: vi.fn<
    (
      orgId: string,
      trigger?: "cron" | "manual",
      options?: { adjudicationDeadlineAt?: number }
    ) => Promise<RunResult>
  >(),
  automationEnabled: vi.fn(),
  executions: [] as MonitoredExecution[],
}));

vi.mock("@/lib/db", () => ({
  default: {
    organization: { findMany: mocks.findOrganizations },
  },
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/timing-safe", () => ({
  bearerMatches: () => mocks.auth,
  safeEqual: () => mocks.auth,
}));
vi.mock("@/lib/recon-agent/run", () => ({
  runReconAgent: mocks.runReconAgent,
}));
vi.mock("@/lib/automation-prefs", () => ({ automationEnabled: mocks.automationEnabled }));
vi.mock("@/lib/cron-monitor", () => ({
  monitorCron: async (
    _slug: string,
    execute: () => Promise<MonitoredExecution>,
  ) => {
    const execution = await execute();
    mocks.executions.push(execution);
    return execution.result;
  },
}));

import { GET } from "./route";

function request(): Request {
  return new Request("https://example.test/api/cron/recon-agent", {
    headers: { authorization: "Bearer test-secret" },
  });
}

function runResult(orgId: string, aiFailures = 0): RunResult {
  return {
    orgId,
    matched: 0,
    expired: 0,
    created: 0,
    sourceUnavailable: 0,
    sourceUnavailableClosed: 0,
    sourceUnavailableDeferred: 0,
    noiseExpired: 0,
    refetchExpired: 0,
    aiSuggested: 0,
    aiFailures,
    openTotal: 0,
  };
}

beforeEach(() => {
  process.env.CRON_JOB_KEY = "test-secret";
  mocks.auth = true;
  mocks.findOrganizations.mockReset();
  mocks.runReconAgent.mockReset();
  mocks.automationEnabled.mockReset();
  mocks.automationEnabled.mockResolvedValue(true);
  mocks.executions.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("recon-agent cron adjudication monitoring", () => {
  it("stops at cron auth before org or preference reads", async () => {
    mocks.auth = false;
    const response = await GET(request() as never);
    expect(response.status).toBe(401);
    expect(mocks.findOrganizations).not.toHaveBeenCalled();
    expect(mocks.automationEnabled).not.toHaveBeenCalled();
    expect(mocks.runReconAgent).not.toHaveBeenCalled();
  });

  it("keeps a valid no-suggestion run healthy", async () => {
    mocks.findOrganizations.mockResolvedValue([{ id: "org1" }]);
    mocks.runReconAgent.mockResolvedValue(runResult("org1"));

    const response = await GET(request() as never);

    await expect(response.json()).resolves.toMatchObject({
      orgs: 1,
      aiFailures: 0,
    });
    expect(mocks.executions).toHaveLength(1);
    expect(mocks.executions[0]).toMatchObject({
      failed: false,
      summary: {
        orgs: 1,
        processed: 1,
        deferred: 0,
        orgErrors: 0,
        aiFailures: 0,
      },
    });
  });

  it("aggregates isolated adjudication failures and fails the monitor", async () => {
    mocks.findOrganizations.mockResolvedValue([{ id: "org1" }, { id: "org2" }]);
    mocks.runReconAgent
      .mockResolvedValueOnce(runResult("org1", 1))
      .mockResolvedValueOnce(runResult("org2", 2));

    const response = await GET(request() as never);

    await expect(response.json()).resolves.toMatchObject({
      orgs: 2,
      aiFailures: 3,
      results: [{ orgId: "org1", aiFailures: 1 }, { orgId: "org2", aiFailures: 2 }],
    });
    expect(mocks.executions).toHaveLength(1);
    expect(mocks.executions[0]).toMatchObject({
      failed: true,
      summary: { orgs: 2, orgErrors: 0, aiFailures: 3 },
    });
  });

  it("skips only the disabled org while continuing the fleet fan-out", async () => {
    mocks.findOrganizations.mockResolvedValue([{ id: "org1" }, { id: "org2" }]);
    mocks.automationEnabled.mockImplementation(async (orgId: string) => orgId === "org2");
    mocks.runReconAgent.mockResolvedValue(runResult("org2"));
    const response = await GET(request() as never);
    await expect(response.json()).resolves.toMatchObject({
      orgs: 2,
      results: [
        { orgId: "org1", ok: true, skipped: "automation_disabled" },
        { orgId: "org2" },
      ],
    });
    expect(mocks.automationEnabled).toHaveBeenNthCalledWith(1, "org1", "reconAgent");
    expect(mocks.automationEnabled).toHaveBeenNthCalledWith(2, "org2", "reconAgent");
    expect(mocks.runReconAgent).toHaveBeenCalledOnce();
    expect(mocks.runReconAgent.mock.calls[0]?.[0]).toBe("org2");
    expect(mocks.executions[0].summary).toMatchObject({ skipped: 1, orgErrors: 0 });
  });

  it("isolates a preference read failure without running that org's pipeline", async () => {
    mocks.findOrganizations.mockResolvedValue([{ id: "org1" }, { id: "org2" }]);
    mocks.automationEnabled
      .mockRejectedValueOnce(new Error("flag read failed"))
      .mockResolvedValueOnce(true);
    mocks.runReconAgent.mockResolvedValue(runResult("org2"));
    const response = await GET(request() as never);
    await expect(response.json()).resolves.toMatchObject({
      results: [{ orgId: "org1", error: true }, { orgId: "org2" }],
    });
    expect(mocks.runReconAgent).toHaveBeenCalledOnce();
    expect(mocks.runReconAgent.mock.calls[0]?.[0]).toBe("org2");
  });

  it("stops the fleet before the route deadline and reports deferred tenants", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    mocks.findOrganizations.mockResolvedValue([{ id: "org1" }, { id: "org2" }]);
    mocks.runReconAgent.mockImplementation(async (orgId) => {
      vi.setSystemTime(new Date(286_000));
      return runResult(orgId);
    });

    const response = await GET(request() as never);

    await expect(response.json()).resolves.toMatchObject({
      orgs: 2,
      processed: 1,
      deferred: 1,
      results: [{ orgId: "org1" }],
    });
    expect(mocks.runReconAgent).toHaveBeenCalledTimes(1);
    expect(mocks.runReconAgent.mock.calls[0]?.[2]).toEqual({
      adjudicationDeadlineAt: 285_000,
    });
    expect(mocks.executions[0]).toMatchObject({
      failed: true,
      summary: { processed: 1, deferred: 1 },
    });
  });
});
