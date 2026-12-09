import { beforeEach, describe, expect, it, vi } from "vitest";

const requireMobileContext = vi.fn();
const executeMobileWorkflowCommand = vi.fn();
const withOrg = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/mobile/context", () => ({
  requireMobileContext: (...args: unknown[]) => requireMobileContext(...args),
}));
vi.mock("@/lib/mobile/workflow-server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/mobile/workflow-server")>();
  return {
    ...actual,
    executeMobileWorkflowCommand: (...args: unknown[]) =>
      executeMobileWorkflowCommand(...args),
  };
});
vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => withOrg(...args),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => captureError(...args),
}));

import { NextRequest } from "next/server";
import { POST } from "./route";

const actor = {
  userId: "user-1",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
  driverId: "driver-1",
};

function request(body: Record<string, unknown>) {
  return new NextRequest("https://example.com/api/mobile/v1/loads/load-1/workflow", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const validBody = {
  command: "acknowledge",
  requestId: "request-123",
  device: { id: "ios-device-1", platform: "ios", appVersion: "1.0.0" },
};
const params = { params: Promise.resolve({ id: "load-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  requireMobileContext.mockResolvedValue(actor);
  withOrg.mockImplementation((_orgId, callback) => callback({ tx: true }));
});

describe("POST /api/mobile/v1/loads/[id]/workflow", () => {
  it("allows only a linked driver", async () => {
    requireMobileContext.mockResolvedValue({
      ...actor,
      role: "dispatcher",
      driverId: null,
    });
    const response = await POST(request(validBody), params);
    expect(response.status).toBe(403);
    expect(executeMobileWorkflowCommand).not.toHaveBeenCalled();
  });

  it("rejects malformed command metadata at the boundary", async () => {
    const response = await POST(
      request({ command: "complete", requestId: "x" }),
      params
    );
    expect(response.status).toBe(400);
    expect(executeMobileWorkflowCommand).not.toHaveBeenCalled();
  });

  it("runs the command inside the tenant transaction", async () => {
    executeMobileWorkflowCommand.mockResolvedValue({
      ok: true,
      replayed: false,
      workflow: {
        state: "Acknowledged",
        nextCommand: "arrive-pickup",
        nextActionLabel: "Mark pickup arrival",
        completedSteps: 1,
        totalSteps: 8,
        vehicleId: null,
      },
      earningsCents: null,
      inspectionId: null,
    });
    const response = await POST(request(validBody), params);
    expect(response.status).toBe(200);
    expect(withOrg).toHaveBeenCalledWith("org-1", expect.any(Function));
    expect(executeMobileWorkflowCommand).toHaveBeenCalledWith(
      actor,
      "load-1",
      expect.objectContaining(validBody),
      expect.any(Object),
      { tx: true }
    );
  });

  it("surfaces required evidence failures with the missing angles", async () => {
    executeMobileWorkflowCommand.mockResolvedValue({
      ok: false,
      reason: "insufficient_evidence",
      phase: "Pickup",
      missingAngles: ["rear", "odometer"],
    });
    const response = await POST(request(validBody), params);
    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      error: "Pickup inspection is missing required evidence.",
      missingAngles: ["rear", "odometer"],
      reason: "insufficient_evidence",
    });
  });

  it("names the refusal reason on every failure, without dropping the prose", async () => {
    // The driver's outbox classifies on this key. Without it a refusal that
    // clears and one that never will are indistinguishable, and the client can
    // only pick which of the two to get wrong. `error` must survive alongside
    // it: every installed binary reads that and nothing else.
    const failures = [
      { ok: false, reason: "not_found" },
      { ok: false, reason: "idempotency_collision" },
      { ok: false, reason: "assignment_changed" },
      { ok: false, reason: "invalid_state", actual: "Assigned", expected: "VinVerified" },
      { ok: false, reason: "vehicle_selection_required" },
      { ok: false, reason: "vin_missing" },
      { ok: false, reason: "vin_mismatch" },
      { ok: false, reason: "inspection_missing" },
      { ok: false, reason: "inspection_unsigned", phase: "Pickup" },
      {
        ok: false,
        reason: "insufficient_evidence",
        phase: "Pickup",
        missingAngles: ["rear"],
      },
      { ok: false, reason: "all_vehicles_waived" },
      { ok: false, reason: "cod_unresolved" },
      { ok: false, reason: "cod_scope_mismatch" },
      { ok: false, reason: "load_status_conflict" },
    ];

    for (const failure of failures) {
      executeMobileWorkflowCommand.mockResolvedValue(failure);
      const response = await POST(request(validBody), params);
      const body = await response.json();
      expect(body.reason).toBe(failure.reason);
      expect(typeof body.error).toBe("string");
      expect(body.error.length).toBeGreaterThan(0);
    }
  });
});
