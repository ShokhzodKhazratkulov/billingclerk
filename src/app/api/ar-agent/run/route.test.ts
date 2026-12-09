import { vi, describe, it, expect, beforeEach } from "vitest";

/**
 * POST /api/ar-agent/run — the Agent Inbox "Run agent now" button's endpoint.
 * Mirrors agent-config/route.test.ts's shape: requireRole mocked to a fixed
 * session (guard ordering isn't under test), runArAgentForOrg is a spy so we
 * assert the thin route dispatches correctly, surfaces the kill switch as a
 * clean 409, and audits the happy path.
 */
const session = { orgId: "org1", role: "owner", email: "owner@tenant.com", userId: "u1" };

vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAction: vi.fn(async () => {}) }));
vi.mock("@/lib/with-org", () => ({ withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => fn({}) }));

const RUN_RESULT = {
  orgId: "org1",
  enabled: true,
  proposed: 3,
  expired: 1,
  autoExecuted: 0,
  autoSkipped: 0,
};

vi.mock("@/lib/ar-agent/run", () => ({
  runArAgentForOrg: vi.fn(async () => RUN_RESULT),
}));

import { NextResponse } from "next/server";
import { POST } from "./route";
import { requireRole } from "@/lib/require-role";
import { logAction } from "@/lib/audit";
import { runArAgentForOrg } from "@/lib/ar-agent/run";

const mockRequireRole = requireRole as unknown as ReturnType<typeof vi.fn>;
const mockRun = runArAgentForOrg as unknown as ReturnType<typeof vi.fn>;
const mockLogAction = logAction as unknown as ReturnType<typeof vi.fn>;

function req() {
  return new Request("http://x/api/ar-agent/run", { method: "POST" });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireRole.mockImplementation(async () => session);
  mockRun.mockResolvedValue(RUN_RESULT);
});

describe("POST /api/ar-agent/run", () => {
  it("403s when requireRole denies (a dispatcher/accountant may not trigger a run)", async () => {
    mockRequireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    const res = await POST(req());
    expect(res.status).toBe(403);
    expect(mockRun).not.toHaveBeenCalled();
  });

  it("happy path: calls runArAgentForOrg for the caller's org, returns the result, and audits it", async () => {
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(mockRun).toHaveBeenCalledWith("org1", expect.any(Date), "manual");
    const body = await res.json();
    expect(body).toEqual(RUN_RESULT);

    expect(mockLogAction).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        action: "arAgent.manualRun",
        entityType: "Organization",
        entityId: "org1",
        changes: { after: RUN_RESULT },
      }),
      expect.anything()
    );
  });

  it("kill-switch-off path: returns a clean 409 with enabled:false and does NOT audit", async () => {
    const disabled = { orgId: "org1", enabled: false, proposed: 0, expired: 0, autoExecuted: 0, autoSkipped: 0, skippedReason: "kill_switch" };
    mockRun.mockResolvedValue(disabled);

    const res = await POST(req());
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject(disabled);
    expect(body.error).toEqual(expect.any(String));
    expect(mockLogAction).not.toHaveBeenCalled();
  });

  it("500s and captures the error when runArAgentForOrg throws", async () => {
    mockRun.mockRejectedValue(new Error("db exploded"));
    const res = await POST(req());
    expect(res.status).toBe(500);
    expect(mockLogAction).not.toHaveBeenCalled();
  });
});
