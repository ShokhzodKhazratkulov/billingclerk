import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * GET /api/cron/verify-agent — the money-verify fan-out cron. Pins:
 *  - 401 when CRON_JOB_KEY auth fails (fail-closed)
 *  - authorized → runs runVerifyAgent per org, per-org failure isolated
 *
 * Seams: @/lib/timing-safe (auth), @/lib/db (org enumeration), @/lib/verify-agent/run
 * (the stage spy), @/lib/observe (swallow).
 */
const authOk = { value: true };
vi.mock("@/lib/timing-safe", () => ({
  bearerMatches: (_header: unknown, secret: unknown) =>
    Boolean(secret) && authOk.value,
  safeEqual: () => authOk.value,
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const orgFindMany = vi.fn();
vi.mock("@/lib/db", () => ({
  default: { organization: { findMany: (...a: unknown[]) => orgFindMany(...a) } },
}));

const runVerifyAgent = vi.fn();
vi.mock("@/lib/verify-agent/run", () => ({
  runVerifyAgent: (...a: unknown[]) => runVerifyAgent(...a),
}));
const automationEnabled = vi.fn();
vi.mock("@/lib/automation-prefs", () => ({
  automationEnabled: (...a: unknown[]) => automationEnabled(...a),
}));

import { GET } from "./route";

function req(): Request {
  return new Request("https://x.test/api/cron/verify-agent", { headers: { authorization: "Bearer whatever" } });
}

beforeEach(() => {
  vi.clearAllMocks();
  authOk.value = true;
  process.env.CRON_JOB_KEY = "s3cr3t";
  orgFindMany.mockResolvedValue([{ id: "org1" }, { id: "org2" }]);
  runVerifyAgent.mockImplementation(async (orgId: string) => ({ orgId, expired: 0, created: 1, openTotal: 1 }));
  automationEnabled.mockResolvedValue(true);
});

describe("auth", () => {
  it("401s when the CRON_JOB_KEY check fails, never enumerating orgs", async () => {
    authOk.value = false;
    const res = await GET(req() as never);
    expect(res.status).toBe(401);
    expect(orgFindMany).not.toHaveBeenCalled();
    expect(runVerifyAgent).not.toHaveBeenCalled();
  });

  it("401s (fail-closed) when CRON_JOB_KEY is unset", async () => {
    delete process.env.CRON_JOB_KEY;
    const res = await GET(req() as never);
    expect(res.status).toBe(401);
  });
});

describe("authorized fan-out", () => {
  it("runs runVerifyAgent for every org and returns per-org results", async () => {
    const res = await GET(req() as never);
    expect(res.status).toBe(200);
    expect(runVerifyAgent).toHaveBeenCalledTimes(2);
    const body = await res.json();
    expect(body.orgs).toBe(2);
    expect(body.results).toHaveLength(2);
    expect(body.results[0]).toMatchObject({ orgId: "org1", created: 1 });
  });

  it("isolates a per-org failure — the fan-out continues and marks that org error:true", async () => {
    runVerifyAgent.mockImplementation(async (orgId: string) => {
      if (orgId === "org1") throw new Error("boom");
      return { orgId, expired: 0, created: 0, openTotal: 0 };
    });
    const res = await GET(req() as never);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.results[0]).toMatchObject({ orgId: "org1", error: true });
    expect(body.results[1]).toMatchObject({ orgId: "org2" });
  });

  it("checks and skips each disabled org without stopping enabled tenants", async () => {
    automationEnabled.mockImplementation(async (orgId: string) => orgId === "org2");
    const res = await GET(req() as never);
    const body = await res.json();
    expect(body.results).toEqual([
      { orgId: "org1", ok: true, skipped: "automation_disabled" },
      { orgId: "org2", expired: 0, created: 1, openTotal: 1 },
    ]);
    expect(automationEnabled).toHaveBeenNthCalledWith(1, "org1", "verifyAgent");
    expect(automationEnabled).toHaveBeenNthCalledWith(2, "org2", "verifyAgent");
    expect(runVerifyAgent).toHaveBeenCalledOnce();
    expect(runVerifyAgent).toHaveBeenCalledWith("org2");
  });

  it("isolates a preference read failure and never runs that org", async () => {
    automationEnabled.mockRejectedValueOnce(new Error("flag failed")).mockResolvedValueOnce(true);
    const res = await GET(req() as never);
    const body = await res.json();
    expect(body.results[0]).toEqual({ orgId: "org1", error: true });
    expect(runVerifyAgent).toHaveBeenCalledOnce();
    expect(runVerifyAgent).toHaveBeenCalledWith("org2");
  });
});
