import { describe, expect, it } from "vitest";
import {
  tripPlanningCandidateCreateSchema,
  tripPlanningCandidateListSchema,
  tripPlanningCandidateMutationSchema,
} from "./planning-candidate-contract";

describe("Trip planning candidate wire contract", () => {
  it("accepts bounded integer-cents planning facts without Load-shaped fields", () => {
    const parsed = tripPlanningCandidateCreateSchema.parse({
      requestId: "candidate-create",
      tripId: null,
      label: "  Toledo return idea  ",
      reference: "board-17",
      notes: null,
      pickupReceipt: "signed-pickup",
      deliveryReceipt: "signed-delivery",
      provisionalGrossCents: 85_001,
      capacityUnits: 2,
    });
    expect(parsed.label).toBe("Toledo return idea");
    expect(parsed.provisionalGrossCents).toBe(85_001);
    expect(tripPlanningCandidateCreateSchema.safeParse({
      ...parsed,
      loadId: "must-not-exist",
    }).success).toBe(false);
    expect(tripPlanningCandidateCreateSchema.safeParse({
      ...parsed,
      provisionalGrossCents: 850.01,
    }).success).toBe(false);
  });

  it("requires one atomic, versioned edit for details and both endpoints", () => {
    const update = {
      action: "update" as const,
      requestId: "candidate-update",
      expectedVersion: 4,
      label: "Detroit to Columbus",
      reference: null,
      notes: "Call after review",
      provisionalGrossCents: 100_000,
      capacityUnits: 1,
      pickupReceipt: "signed-pickup",
      deliveryReceipt: "signed-delivery",
    };
    expect(tripPlanningCandidateMutationSchema.safeParse(update).success).toBe(true);
    expect(tripPlanningCandidateMutationSchema.safeParse({
      ...update,
      deliveryReceipt: undefined,
    }).success).toBe(false);
    expect(tripPlanningCandidateMutationSchema.safeParse({
      action: "dismiss",
      requestId: "candidate-dismiss",
      expectedVersion: 0,
    }).success).toBe(false);
  });

  it("keeps list scope exact and bounded", () => {
    expect(tripPlanningCandidateListSchema.parse({ scope: "unassigned" })).toEqual({
      scope: "unassigned",
      status: "Active",
      limit: 50,
    });
    expect(tripPlanningCandidateListSchema.safeParse({ scope: "trip" }).success).toBe(false);
    expect(tripPlanningCandidateListSchema.safeParse({
      scope: "all",
      tripId: "trip-1",
    }).success).toBe(false);
    expect(tripPlanningCandidateListSchema.safeParse({ limit: 101 }).success).toBe(false);
  });
});
