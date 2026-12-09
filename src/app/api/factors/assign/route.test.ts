import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const actor = { orgId: "org_1", role: "accountant", email: "a@example.com", userId: "u_1" };
  return {
    actor,
    requireRole: vi.fn(async () => actor),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: object) => unknown) => fn({})),
    assignFactor: vi.fn(async () => ({ financialsId: "fin_1", loadId: "load_1", assignedFactor: { id: "factor_1" } })),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/factoring/assign", () => ({
  FactorAssignmentError: class FactorAssignmentError extends Error {},
  assignFactor: mocks.assignFactor,
}));
vi.mock("@/lib/client-ip", () => ({ clientIp: vi.fn(() => "127.0.0.1") }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest } from "next/server";
import { POST } from "./route";

function request(body: unknown) {
  return new NextRequest("http://local/api/factors/assign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => vi.clearAllMocks());

describe("POST /api/factors/assign", () => {
  it("pins accounting roles and delegates only ids within the actor org", async () => {
    const response = await POST(request({ financialsId: "fin_1", factorId: "factor_1" }));
    expect(response.status).toBe(200);
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "accountant"]);
    expect(mocks.assignFactor).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      "fin_1",
      "factor_1",
      expect.objectContaining({ actor: mocks.actor }),
    );
  });

  it("refuses a client claim that the factor advanced before any write", async () => {
    const response = await POST(request({
      financialsId: "fin_1",
      factorId: "factor_1",
      advanced: true,
    }));
    expect(response.status).toBe(400);
    expect(mocks.assignFactor).not.toHaveBeenCalled();
  });
});
