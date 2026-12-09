import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const actor = { orgId: "org_1", role: "accountant", email: "a@example.com", userId: "u_1" };
  return {
    actor,
    requireRole: vi.fn(async () => actor),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: object) => unknown) => fn({})),
    releaseFactor: vi.fn(async () => ({
      financialsId: "fin_1",
      loadId: "load_1",
      assignedFactor: null,
    })),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/factoring/assign", () => ({
  FactorAssignmentError: class FactorAssignmentError extends Error {},
  releaseFactor: mocks.releaseFactor,
}));
vi.mock("@/lib/client-ip", () => ({ clientIp: vi.fn(() => "127.0.0.1") }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest } from "next/server";
import { POST } from "./route";

function request(body: unknown) {
  return new NextRequest("http://local/api/factors/release", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => vi.clearAllMocks());

describe("POST /api/factors/release", () => {
  it("pins release to accounting roles and the actor tenant", async () => {
    const response = await POST(request({ financialsId: "fin_1" }));
    expect(response.status).toBe(200);
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "accountant"]);
    expect(mocks.releaseFactor).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      "fin_1",
      expect.objectContaining({ actor: mocks.actor }),
    );
  });

  it("refuses client claims about payment or advance state", async () => {
    const response = await POST(request({ financialsId: "fin_1", advanced: false }));
    expect(response.status).toBe(400);
    expect(mocks.releaseFactor).not.toHaveBeenCalled();
  });
});
