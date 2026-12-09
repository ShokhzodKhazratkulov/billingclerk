import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  withOrg: vi.fn(),
  requireTripWritesEnabledTx: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  mutate: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/trips/settings", () => ({
  requireTripWritesEnabledTx: mocks.requireTripWritesEnabledTx,
  TripOperationsDisabledError: class TripOperationsDisabledError extends Error {},
  TripDriverPayDisabledError: class TripDriverPayDisabledError extends Error {},
}));
vi.mock("@/lib/trips/planning-candidate-read", () => ({
  listTripPlanningCandidates: mocks.list,
}));
vi.mock("@/lib/trips/planning-candidate-server", () => ({
  createTripPlanningCandidate: mocks.create,
  mutateTripPlanningCandidate: mocks.mutate,
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { GET, POST } from "@/app/api/trips/planning-candidates/route";
import { PATCH } from "@/app/api/trips/planning-candidates/[id]/route";

const actor = { orgId: "org-a", userId: "user-a", role: "dispatcher" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(actor);
  mocks.withOrg.mockImplementation(async (_orgId: string, fn: (tx: object) => unknown) => fn({}));
  mocks.list.mockResolvedValue({ items: [], nextCursor: null, cache: "private_no_store" });
  mocks.create.mockResolvedValue({
    ok: true,
    receipt: {
      candidateId: "00000000-0000-4000-8000-000000000001",
      status: "Active",
      version: 1,
      tripId: null,
      effect: "created",
    },
  });
  mocks.mutate.mockResolvedValue({
    ok: true,
    receipt: {
      candidateId: "00000000-0000-4000-8000-000000000001",
      status: "Dismissed",
      version: 2,
      tripId: null,
      effect: "dismissed",
    },
  });
});

describe("Trip planning candidate routes", () => {
  it("lists only through the dispatcher role and exact tenant filter", async () => {
    const response = await GET(new NextRequest(
      "https://app.example.test/api/trips/planning-candidates?scope=trip&tripId=trip-1&limit=25"
    ));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(mocks.list).toHaveBeenCalledWith({}, actor, {
      scope: "trip",
      tripId: "trip-1",
      status: "Active",
      limit: 25,
    });
  });

  it("creates with a private raw receipt and gates writes inside withOrg", async () => {
    const body = {
      requestId: "candidate-create",
      tripId: null,
      label: "Return idea",
      reference: null,
      notes: null,
      pickupReceipt: "signed-pickup",
      deliveryReceipt: "signed-delivery",
      provisionalGrossCents: 85_001,
      capacityUnits: 2,
    };
    const response = await POST(new NextRequest(
      "https://app.example.test/api/trips/planning-candidates",
      { method: "POST", body: JSON.stringify(body) }
    ));
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({ effect: "created", version: 1 });
    expect(mocks.requireTripWritesEnabledTx).toHaveBeenCalledWith({}, "org-a");
    expect(mocks.create).toHaveBeenCalledWith({}, actor, body);
  });

  it("accepts one atomic full edit and rejects partial/unknown bodies", async () => {
    const edit = {
      action: "update",
      requestId: "candidate-update",
      expectedVersion: 1,
      label: "Edited",
      reference: null,
      notes: null,
      pickupReceipt: "signed-pickup",
      deliveryReceipt: "signed-delivery",
      provisionalGrossCents: null,
      capacityUnits: 1,
    };
    const response = await PATCH(new NextRequest(
      "https://app.example.test/api/trips/planning-candidates/candidate-1",
      { method: "PATCH", body: JSON.stringify(edit) }
    ), { params: Promise.resolve({ id: "candidate-1" }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.mutate).toHaveBeenCalledWith({}, actor, "candidate-1", edit);

    const partial = await PATCH(new NextRequest(
      "https://app.example.test/api/trips/planning-candidates/candidate-1",
      { method: "PATCH", body: JSON.stringify({ ...edit, deliveryReceipt: undefined }) }
    ), { params: Promise.resolve({ id: "candidate-1" }) });
    expect(partial.status).toBe(400);
    expect(partial.headers.get("cache-control")).toBe("private, no-store");
  });

  it("keeps auth failures private and makes no tenant call", async () => {
    mocks.requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 })
    );
    const response = await GET(new NextRequest(
      "https://app.example.test/api/trips/planning-candidates"
    ));
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
});
