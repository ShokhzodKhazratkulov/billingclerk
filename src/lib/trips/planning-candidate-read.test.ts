import type { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { tripScenarioCandidateSchema } from "./scenario-contract";
import { verifyTripLocationReceipt } from "./location-receipt";
import {
  listTripPlanningCandidates,
  projectTripPlanningCandidate,
  type PlanningCandidateRow,
} from "./planning-candidate-read";

const actor = { orgId: "org-a", userId: "user-a" };
const now = new Date("2026-08-24T12:00:00.000Z");
const oldSecret = process.env.BETTER_AUTH_SECRET;
const row: PlanningCandidateRow = {
  id: "00000000-0000-4000-8000-000000000001",
  orgId: "org-a",
  tripId: "trip-1",
  status: "Active",
  version: 2,
  label: "Toledo return",
  reference: "board-17",
  notes: null,
  pickupProvider: "mapbox",
  pickupMapboxId: "place.pickup",
  pickupName: "Detroit",
  pickupAddress: "1 Test Way",
  pickupCity: "Detroit",
  pickupState: "MI",
  pickupPostalCode: "48201",
  pickupLocationType: "place",
  pickupLatitude: 42.33,
  pickupLongitude: -83.05,
  deliveryProvider: "mapbox",
  deliveryMapboxId: "place.delivery",
  deliveryName: "Toledo",
  deliveryAddress: null,
  deliveryCity: "Toledo",
  deliveryState: "OH",
  deliveryPostalCode: null,
  deliveryLocationType: "place",
  deliveryLatitude: 41.65,
  deliveryLongitude: -83.54,
  provisionalGrossCents: 85_001,
  capacityUnits: 2,
  dismissedAt: null,
  createdAt: new Date("2026-08-24T10:00:00.000Z"),
  updatedAt: new Date("2026-08-24T11:00:00.000Z"),
  trip: { status: "Planning" },
};

beforeAll(() => {
  process.env.BETTER_AUTH_SECRET = "trip-candidate-read-secret-32";
});

afterAll(() => {
  if (oldSecret === undefined) delete process.env.BETTER_AUTH_SECRET;
  else process.env.BETTER_AUTH_SECRET = oldSecret;
});

describe("durable planning candidate projection", () => {
  it("mints fresh actor-bound scenario receipts from permanent canonical facts", () => {
    const projected = projectTripPlanningCandidate(row, actor, now);
    expect(projected.planningState).toBe("available");
    expect(tripScenarioCandidateSchema.safeParse(projected.scenarioCandidate).success).toBe(true);
    const pickup = projected.scenarioCandidate?.pickup;
    expect(pickup?.storage).toBe("permanent");
    expect(verifyTripLocationReceipt(pickup!.receipt, actor, now)).toMatchObject({
      ok: true,
      storage: "permanent",
      mapboxId: "place.pickup",
      location: { latitude: 42.33, longitude: -83.05 },
    });
    expect(verifyTripLocationReceipt(
      pickup!.receipt,
      { orgId: actor.orgId, userId: "other-user" },
      now
    )).toEqual({ ok: false, reason: "scope_mismatch" });
  });

  it("never presents dismissed or non-Planning attachments as scenario-ready", () => {
    expect(projectTripPlanningCandidate({
      ...row,
      status: "Dismissed",
      dismissedAt: now,
    }, actor, now)).toMatchObject({ planningState: "dismissed", scenarioCandidate: null });
    expect(projectTripPlanningCandidate({
      ...row,
      trip: { status: "Ready" },
    }, actor, now)).toMatchObject({ planningState: "trip_not_planning", scenarioCandidate: null });
  });

  it("uses a bounded tenant/filter cursor query", async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const findMany = vi.fn().mockResolvedValue([row]);
    const tx = {
      tripPlanningCandidate: { findFirst, findMany },
    } as unknown as Prisma.TransactionClient;
    const result = await listTripPlanningCandidates(tx, actor, {
      scope: "trip",
      tripId: "trip-1",
      status: "Active",
      limit: 25,
    }, now);
    expect(result).toMatchObject({ nextCursor: null, cache: "private_no_store" });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ orgId: "org-a", tripId: "trip-1", status: "Active" }),
      take: 26,
    }));
    expect(findFirst).not.toHaveBeenCalled();
  });
});
