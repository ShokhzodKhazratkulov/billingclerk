import type { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { OrgSession } from "@/lib/require-auth";
import { hashTripCommandIntent } from "./command-store";
import { mintTripLocationReceipt } from "./location-receipt";
import {
  createTripPlanningCandidate,
  mutateTripPlanningCandidate,
} from "./planning-candidate-server";

const actor = {
  orgId: "org-a",
  userId: "user-a",
  email: "dispatcher@example.test",
  role: "dispatcher",
} as OrgSession;
const now = new Date("2026-08-24T12:00:00.000Z");
const oldSecret = process.env.BETTER_AUTH_SECRET;

function locationReceipt(mapboxId: string, storage: "temporary" | "permanent" = "permanent") {
  return mintTripLocationReceipt({
    ...actor,
    mapboxId,
    storage,
    location: {
      name: mapboxId,
      address: null,
      city: null,
      state: null,
      postalCode: null,
      locationType: "place",
      latitude: mapboxId === "pickup" ? 42 : 41,
      longitude: -83,
    },
    now,
  });
}

function tx(overrides: Record<string, unknown> = {}): Prisma.TransactionClient {
  return {
    $executeRaw: vi.fn().mockResolvedValue(1),
    tripPlanningCandidateCommand: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({}),
    },
    tripPlanningCandidate: {
      create: vi.fn().mockResolvedValue({
        id: "00000000-0000-4000-8000-000000000001",
        status: "Active",
        version: 1,
        tripId: null,
      }),
      findFirst: vi.fn().mockResolvedValue({
        id: "00000000-0000-4000-8000-000000000001",
        status: "Active",
        version: 1,
        tripId: null,
      }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    trip: { findFirst: vi.fn().mockResolvedValue({ status: "Planning" }) },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
    ...overrides,
  } as unknown as Prisma.TransactionClient;
}

beforeAll(() => {
  process.env.BETTER_AUTH_SECRET = "trip-candidate-server-secret-32";
});

afterAll(() => {
  if (oldSecret === undefined) delete process.env.BETTER_AUTH_SECRET;
  else process.env.BETTER_AUTH_SECRET = oldSecret;
});

describe("Trip planning candidate writes", () => {
  it("creates only a planning candidate, immutable command, and critical audit", async () => {
    const client = tx();
    const result = await createTripPlanningCandidate(client, actor, {
      requestId: "candidate-create",
      tripId: null,
      label: "Return idea",
      reference: null,
      notes: null,
      pickupReceipt: locationReceipt("pickup"),
      deliveryReceipt: locationReceipt("delivery"),
      provisionalGrossCents: 85_001,
      capacityUnits: 2,
    }, now);
    expect(result).toMatchObject({
      ok: true,
      receipt: { status: "Active", version: 1, effect: "created", tripId: null },
    });
    expect(client.tripPlanningCandidate.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        orgId: "org-a",
        pickupProvider: "mapbox",
        pickupMapboxId: "pickup",
        provisionalGrossCents: 85_001,
        capacityUnits: 2,
      }),
    }));
    expect(client.tripPlanningCandidateCommand.create).toHaveBeenCalledTimes(1);
    expect(client.auditLog.create).toHaveBeenCalledTimes(1);
    expect((client as unknown as { load?: unknown }).load).toBeUndefined();
  });

  it("rejects temporary Mapbox facts before any candidate row is written", async () => {
    const client = tx();
    const result = await createTripPlanningCandidate(client, actor, {
      requestId: "temporary-create",
      label: "Temporary idea",
      pickupReceipt: locationReceipt("pickup", "temporary"),
      deliveryReceipt: locationReceipt("delivery"),
      provisionalGrossCents: null,
      capacityUnits: 1,
    }, now);
    expect(result).toMatchObject({ ok: false, code: "candidate_location_not_permanent" });
    expect(client.tripPlanningCandidate.create).not.toHaveBeenCalled();
  });

  it("updates route and details together under one expected-version CAS", async () => {
    const client = tx();
    const input = {
      action: "update" as const,
      requestId: "candidate-update",
      expectedVersion: 1,
      label: "Edited idea",
      reference: "board-22",
      notes: "Reviewed",
      pickupReceipt: locationReceipt("pickup"),
      deliveryReceipt: locationReceipt("delivery"),
      provisionalGrossCents: 99_999,
      capacityUnits: 3,
    };
    await expect(mutateTripPlanningCandidate(
      client,
      actor,
      "00000000-0000-4000-8000-000000000001",
      input,
      now
    )).resolves.toMatchObject({
      ok: true,
      receipt: { effect: "updated", version: 2 },
    });
    expect(client.tripPlanningCandidate.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ orgId: "org-a", version: 1, status: "Active" }),
      data: expect.objectContaining({
        label: "Edited idea",
        reference: "board-22",
        pickupMapboxId: "pickup",
        deliveryMapboxId: "delivery",
        provisionalGrossCents: 99_999,
        capacityUnits: 3,
        version: { increment: 1 },
      }),
    }));
  });

  it("replays an update before rechecking its now-invalid location receipts", async () => {
    const candidateId = "00000000-0000-4000-8000-000000000001";
    const input = {
      action: "update" as const,
      requestId: "candidate-update-replay",
      expectedVersion: 1,
      label: "Edited idea",
      reference: null,
      notes: null,
      pickupReceipt: "expired",
      deliveryReceipt: "expired",
      provisionalGrossCents: null,
      capacityUnits: 1,
    };
    const { requestId, ...payload } = input;
    const storedReceipt = {
      candidateId,
      status: "Active",
      version: 2,
      tripId: null,
      effect: "updated",
    };
    const client = tx({
      tripPlanningCandidateCommand: {
        findFirst: vi.fn().mockResolvedValue({
          candidateId,
          command: "update",
          payloadHash: hashTripCommandIntent(
            "trip_planning_candidate.update",
            candidateId,
            payload
          ),
          result: storedReceipt,
        }),
        create: vi.fn(),
      },
    });
    await expect(mutateTripPlanningCandidate(client, actor, candidateId, input, now))
      .resolves.toEqual({ ok: true, receipt: storedReceipt });
    expect(client.tripPlanningCandidate.findFirst).not.toHaveBeenCalled();
    expect(requestId).toBe("candidate-update-replay");
  });

  it("fails closed for stale and cross-tenant candidate ids", async () => {
    const stale = tx();
    await expect(mutateTripPlanningCandidate(stale, actor, "candidate-1", {
      action: "dismiss",
      requestId: "dismiss-stale",
      expectedVersion: 9,
    }, now)).resolves.toMatchObject({ ok: false, code: "candidate_stale", currentVersion: 1 });
    expect(stale.tripPlanningCandidate.updateMany).not.toHaveBeenCalled();

    const hidden = tx({
      tripPlanningCandidate: {
        findFirst: vi.fn().mockResolvedValue(null),
        updateMany: vi.fn(),
      },
    });
    await expect(mutateTripPlanningCandidate(hidden, actor, "other-org-candidate", {
      action: "dismiss",
      requestId: "dismiss-hidden",
      expectedVersion: 1,
    }, now)).resolves.toMatchObject({ ok: false, code: "candidate_not_found" });
  });
});
