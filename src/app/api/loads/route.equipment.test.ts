/**
 * Equipment is a Driver-profile concern. These route tests guard the trust
 * boundary: stale UI bundles and direct callers get a loud 400 instead of an
 * ad-hoc Load.truckId/trailerId write (or z.object silently dropping the key).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = {
  orgId: "org1",
  role: "admin",
  email: "admin@tenant.com",
  userId: "u1",
};

vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn(), observeWarning: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAction: vi.fn(async () => {}) }));
vi.mock("@/lib/customer", () => ({ resolveCustomerId: vi.fn() }));
vi.mock("@/lib/credit-limit-server", () => ({
  evaluateCustomerCreditForLoadTx: vi.fn(async () => null),
}));
vi.mock("@/lib/p6/legacy-sync", () => import("@/test/p6-legacy-sync-mock"));
vi.mock("@/lib/mobile/load-assignment-server", () => ({
  guardLoadWorkflowReassignment: vi.fn(),
  scheduleNewLoadAssignmentNotification: vi.fn(),
  reconcileAssignedWorkflow: vi.fn(),
}));
const withOrgMock = vi.fn();
vi.mock("@/lib/with-org", () => ({ withOrg: (...args: unknown[]) => withOrgMock(...args) }));

import { NextRequest } from "next/server";
import { POST, PUT } from "./route";

function request(method: "POST" | "PUT", body: unknown) {
  return new NextRequest("http://x/api/loads", {
    method,
    body: JSON.stringify(body),
  });
}

beforeEach(() => vi.clearAllMocks());

describe("load equipment write boundary", () => {
  it.each(["truckId", "trailerId"] as const)(
    "rejects direct %s assignment on PUT before opening a transaction",
    async (field) => {
      const response = await PUT(request("PUT", { id: "load_1", [field]: "asset_1" }));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: "Invalid input",
        issues: [expect.objectContaining({ path: [field] })],
      });
      expect(withOrgMock).not.toHaveBeenCalled();
    }
  );

  it("rejects the old empty-string equipment clear contract", async () => {
    const response = await PUT(request("PUT", { id: "load_1", truckId: "" }));
    expect(response.status).toBe(400);
    expect(withOrgMock).not.toHaveBeenCalled();
  });

  it.each(["truckId", "trailerId"] as const)(
    "rejects direct %s assignment on POST instead of silently dropping it",
    async (field) => {
      const response = await POST(request("POST", { customerName: "Broker", [field]: "asset_1" }));
      expect(response.status).toBe(400);
      expect(withOrgMock).not.toHaveBeenCalled();
    }
  );
});
