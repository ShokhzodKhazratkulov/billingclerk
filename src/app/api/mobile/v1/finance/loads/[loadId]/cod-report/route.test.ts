import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const requireMobileContext = vi.fn();
const reportCodCollection = vi.fn();

vi.mock("@/lib/mobile/context", () => ({
  requireMobileContext: (...args: unknown[]) => requireMobileContext(...args),
}));
vi.mock("@/lib/mobile/cod-server", async () => {
  const actual = await vi.importActual("@/lib/mobile/cod-server");
  return {
    ...actual,
    reportCodCollection: (...args: unknown[]) => reportCodCollection(...args),
  };
});
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => fn({ tx: true }),
}));
const captureError = vi.fn();
vi.mock("@/lib/observe", () => ({ captureError: (...args: unknown[]) => captureError(...args) }));

import { TripOperationsDisabledError } from "@/lib/trips/settings";
import { POST } from "./route";

const actor = {
  userId: "user-1",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
  driverId: "driver-1",
};
const tripScope = {
  tripId: "trip-1",
  stopId: "stop-delivery",
  movementId: "movement-1",
};

function request() {
  return new NextRequest(
    "https://example.com/api/mobile/v1/finance/loads/load-1/cod-report",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        requestId: "request-cod-1",
        amountCents: 12_500,
        outcome: "full",
        collectedOn: "2026-08-23",
        tripScope,
      }),
    }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireMobileContext.mockResolvedValue(actor);
});

describe("POST mobile COD report", () => {
  it("preserves exact Trip scope through the route boundary", async () => {
    reportCodCollection.mockResolvedValue({
      ok: true,
      replayed: false,
      collection: { loadId: "load-1", tripScope },
    });
    const response = await POST(request(), {
      params: Promise.resolve({ loadId: "load-1" }),
    });

    expect(response.status).toBe(200);
    expect(reportCodCollection).toHaveBeenCalledWith(
      actor,
      "load-1",
      expect.objectContaining({ amountCents: 12_500, tripScope }),
      expect.any(Object),
      { tx: true }
    );
  });

  it("refuses a Trip-scoped report with 403 when Trip Operations is disabled", async () => {
    // The gate now runs BEFORE the row locks, so a disabled org throws out of
    // the transaction instead of returning a typed result. Unmapped that is a
    // 500, and the phone's outbox retries >= 500 forever.
    reportCodCollection.mockRejectedValue(new TripOperationsDisabledError());
    const response = await POST(request(), {
      params: Promise.resolve({ loadId: "load-1" }),
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      reason: "trip_operations_disabled",
    });
    expect(captureError).not.toHaveBeenCalled();
  });

  it("returns a typed terminal refusal after Trip scope drift", async () => {
    reportCodCollection.mockResolvedValue({ ok: false, reason: "scope_conflict" });
    const response = await POST(request(), {
      params: Promise.resolve({ loadId: "load-1" }),
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      reason: "cod_scope_conflict",
    });
  });
});
