import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { PHOTO_ANGLES } from "@/lib/inspection-shared";

const resolveInspectionToken = vi.fn();
const signPickup = vi.fn();
const signDelivery = vi.fn();
const authorizeInspectionExecutionScope = vi.fn();
const putDocument = vi.fn();
const withOrg = vi.fn();

vi.mock("@/lib/inspection", () => ({
  attestationAuditFragment: vi.fn(),
  attestationIsDeclared: () => false,
  resolveInspectionToken: (...args: unknown[]) =>
    resolveInspectionToken(...args),
  signPickup: (...args: unknown[]) => signPickup(...args),
  signDelivery: (...args: unknown[]) => signDelivery(...args),
}));
vi.mock("@/lib/inspection-execution-authority", () => ({
  authorizeInspectionExecutionScope: (...args: unknown[]) =>
    authorizeInspectionExecutionScope(...args),
}));
vi.mock("@/lib/storage", () => ({
  isStorageConfigured: () => true,
  putDocument: (...args: unknown[]) => putDocument(...args),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => withOrg(...args),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ ok: true })),
  rateLimitedResponse: vi.fn(),
}));
vi.mock("@/lib/audit", () => ({ logAction: vi.fn() }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/client-ip", () => ({ clientIp: () => "127.0.0.1" }));
vi.mock("@/lib/telegram/operator-driver-event", () => ({
  notifyOperatorDriverEvent: vi.fn(),
}));

import { POST } from "./route";

const directScope = {
  kind: "Direct" as const,
  driverId: "driver-1",
  loadId: "load-1",
  vehicleId: "vehicle-1",
};
const tripScope = {
  kind: "Trip" as const,
  driverId: "driver-1",
  loadId: "load-1",
  vehicleId: "vehicle-1",
  tripId: "trip-1",
  stopId: "pickup-stop",
  movementId: "movement-1",
};
const inspection = {
  id: "inspection-1",
  orgId: "org-1",
  loadId: "load-1",
  orderId: "order-1",
  vehicleId: "vehicle-1",
  status: "Draft",
};

function pickupRequest(clientMutationId?: string) {
  const form = new FormData();
  form.set("token", "token-1");
  form.set("consignorName", "Origin contact");
  if (clientMutationId) form.set("clientMutationId", clientMutationId);
  form.set(
    "consignorSignature",
    new File([new Uint8Array([1])], "consignor.png", { type: "image/png" })
  );
  form.set(
    "driverSignature",
    new File([new Uint8Array([2])], "driver.png", { type: "image/png" })
  );
  return new NextRequest("https://example.com/api/inspect/sign", {
    method: "POST",
    body: form,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  putDocument
    .mockResolvedValueOnce("documents/inspections/org-1/consignor.png")
    .mockResolvedValueOnce("documents/inspections/org-1/driver.png");
  withOrg.mockImplementation(
    (_orgId: string, callback: (tx: unknown) => unknown) =>
      callback({
        inspectionPhoto: {
          findMany: vi.fn(async () =>
            PHOTO_ANGLES.map((angle) => ({ angle }))
          ),
        },
      })
  );
});

describe("POST /api/inspect/sign — durable execution authority", () => {
  it("refuses a Direct token after the load became Trip-owned before signing", async () => {
    resolveInspectionToken.mockResolvedValue({
      state: "ok",
      tokenId: "token-row-1",
      orgId: "org-1",
      inspectionId: "inspection-1",
      phase: "Pickup",
      executionScope: directScope,
      inspection,
    });
    authorizeInspectionExecutionScope.mockResolvedValue({
      ok: false,
      reason: "execution_owner_changed",
    });

    const response = await POST(pickupRequest());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      reason: "execution_scope_conflict",
      authorityReason: "execution_owner_changed",
    });
    expect(authorizeInspectionExecutionScope).toHaveBeenCalledWith(
      expect.any(Object),
      "org-1",
      inspection,
      "Pickup",
      directScope,
      null
    );
    expect(signPickup).not.toHaveBeenCalled();
  });

  it("refuses a Trip token after reassignment and never reaches the signer", async () => {
    resolveInspectionToken.mockResolvedValue({
      state: "ok",
      tokenId: "token-row-2",
      orgId: "org-1",
      inspectionId: "inspection-1",
      phase: "Pickup",
      executionScope: tripScope,
      inspection,
    });
    authorizeInspectionExecutionScope.mockResolvedValue({
      ok: false,
      reason: "driver_assignment_changed",
    });

    const response = await POST(pickupRequest());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      reason: "execution_scope_conflict",
      authorityReason: "driver_assignment_changed",
    });
    expect(signPickup).not.toHaveBeenCalled();
  });

  it("copies the reauthorized scope into the signed phase input", async () => {
    resolveInspectionToken.mockResolvedValue({
      state: "ok",
      tokenId: "token-row-3",
      orgId: "org-1",
      inspectionId: "inspection-1",
      phase: "Pickup",
      executionScope: tripScope,
      inspection,
    });
    authorizeInspectionExecutionScope.mockResolvedValue({
      ok: true,
      replayed: false,
    });
    signPickup.mockResolvedValue({ ok: true });

    const response = await POST(pickupRequest());

    expect(response.status).toBe(200);
    expect(signPickup).toHaveBeenCalledWith(
      "org-1",
      "inspection-1",
      expect.objectContaining({ executionScope: tripScope }),
      expect.any(Object)
    );
  });

  it("preserves an exact lost-ACK replay after ownership changed", async () => {
    resolveInspectionToken.mockResolvedValue({
      state: "ok",
      tokenId: "token-row-4",
      orgId: "org-1",
      inspectionId: "inspection-1",
      phase: "Pickup",
      executionScope: directScope,
      inspection,
    });
    authorizeInspectionExecutionScope.mockResolvedValue({
      ok: true,
      replayed: true,
    });

    const response = await POST(pickupRequest("pickup-request-1"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      status: "PickupSigned",
      replayed: true,
    });
    expect(signPickup).not.toHaveBeenCalled();
  });

  it("refuses a mutation replay whose stored signed scope differs", async () => {
    resolveInspectionToken.mockResolvedValue({
      state: "ok",
      tokenId: "token-row-5",
      orgId: "org-1",
      inspectionId: "inspection-1",
      phase: "Pickup",
      executionScope: tripScope,
      inspection,
    });
    authorizeInspectionExecutionScope.mockResolvedValue({
      ok: false,
      reason: "idempotency_collision",
    });

    const response = await POST(pickupRequest("pickup-request-1"));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      reason: "idempotency_collision",
      authorityReason: "idempotency_collision",
    });
    expect(signPickup).not.toHaveBeenCalled();
  });
});
