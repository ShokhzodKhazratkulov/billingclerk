import { describe, expect, it } from "vitest";
import {
  createTripInputSchema,
  createTripWireInputSchema,
  tripAmendSchema,
  tripAssignmentSchema,
  tripPlanUpdateSchema,
  tripBuilderCreateSchema,
  tripBuilderQuerySchema,
  tripCancelSchema,
  tripCompleteSchema,
  tripExecutionSchema,
  tripReadySchema,
  tripListQuerySchema,
  tripStopReorderSchema,
} from "./contract";

describe("Trip wire contracts", () => {
  it("accepts a minimal planning trip and normalizes a blank name", () => {
    expect(createTripInputSchema.parse({ requestId: "request-1", name: "   " })).toEqual({
      requestId: "request-1",
      name: null,
    });
    expect(
      createTripInputSchema.safeParse({ requestId: "request-2", startAnchor: { name: "Detroit yard" } }).success
    ).toBe(true);
    expect(createTripInputSchema.safeParse({ requestId: "request-3", startAnchor: {} }).success).toBe(false);
    expect(
      createTripInputSchema.safeParse({ requestId: "request-4", startAnchor: { latitude: 42.3 } }).success
    ).toBe(false);
    expect(
      createTripInputSchema.safeParse({
        requestId: "request-5",
        startAnchor: { latitude: 42.3314, longitude: -83.0458 },
      }).success
    ).toBe(true);
  });

  it("refuses an end before the start and unknown mutation fields", () => {
    expect(
      createTripInputSchema.safeParse({
        requestId: "request-6",
        plannedStartAt: "2026-08-21T12:00:00.000Z",
        plannedEndAt: "2026-08-21T11:00:00.000Z",
      }).success
    ).toBe(false);
    expect(
      tripAssignmentSchema.safeParse({
        requestId: "request-1",
        expectedVersion: 0,
        driverId: null,
        truckId: null,
        trailerId: null,
        role: "owner",
      }).success
    ).toBe(false);
  });

  it("accepts only signed anchor receipts and bounded candidate revisions at the public create edge", () => {
    expect(createTripWireInputSchema.parse({
      requestId: "request-wire",
      startAnchorReceipt: "signed-start",
      endAnchorReceipt: null,
      candidateSelections: [{
        id: "00000000-0000-4000-8000-000000000001",
        expectedVersion: 3,
      }],
    })).toMatchObject({
      startAnchorReceipt: "signed-start",
      candidateSelections: [{ expectedVersion: 3 }],
    });
    expect(createTripWireInputSchema.safeParse({
      requestId: "raw-anchor",
      startAnchor: { name: "Client-authored", latitude: 40, longitude: -80 },
    }).success).toBe(false);
    expect(createTripWireInputSchema.safeParse({
      requestId: "duplicate-candidates",
      candidateSelections: [
        { id: "candidate-1", expectedVersion: 1 },
        { id: "candidate-1", expectedVersion: 2 },
      ],
    }).success).toBe(false);
  });

  it("requires exact keep, clear, or signed-replace plan anchor actions", () => {
    expect(tripPlanUpdateSchema.safeParse({
      requestId: "plan-update",
      expectedVersion: 2,
      plannedStartAt: null,
      plannedEndAt: null,
      startAnchor: { action: "keep" },
      endAnchor: { action: "replace", receipt: "signed-end" },
    }).success).toBe(true);
    expect(tripPlanUpdateSchema.safeParse({
      requestId: "plan-update-bad",
      expectedVersion: 2,
      plannedStartAt: "2026-08-25T12:00:00.000Z",
      plannedEndAt: "2026-08-25T11:00:00.000Z",
      startAnchor: { action: "replace" },
      endAnchor: { action: "clear" },
    }).success).toBe(false);
  });

  it("requires an optimistic version and an exact unique stop order", () => {
    expect(
      tripStopReorderSchema.safeParse({
        requestId: "request-1",
        expectedVersion: 3,
        stopIds: ["s1", "s2"],
      }).success
    ).toBe(true);
    expect(
      tripStopReorderSchema.safeParse({
        requestId: "request-1",
        expectedVersion: 3,
        stopIds: ["s1", "s1"],
      }).success
    ).toBe(false);
    expect(
      tripStopReorderSchema.safeParse({ requestId: "request-1", stopIds: ["s1"] }).success
    ).toBe(false);
  });

  it("requires a nonblank cancellation reason", () => {
    expect(
      tripCancelSchema.safeParse({
        requestId: "request-1",
        expectedVersion: 1,
        reason: "Dispatcher cancelled duplicate plan",
      }).success
    ).toBe(true);
    expect(
      tripCancelSchema.safeParse({
        requestId: "request-1",
        expectedVersion: 1,
        reason: "   ",
      }).success
    ).toBe(false);
  });

  it("refuses a reversed list date range", () => {
    expect(
      tripListQuerySchema.safeParse({
        plannedFrom: "2026-08-22T00:00:00.000Z",
        plannedTo: "2026-08-21T00:00:00.000Z",
      }).success
    ).toBe(false);
    expect(
      tripListQuerySchema.safeParse({
        plannedFrom: "2026-08-21T00:00:00.000Z",
        plannedTo: "2026-08-22T00:00:00.000Z",
      }).success
    ).toBe(true);
  });

  it("pins a real calendar driver-day and an exact unique load snapshot", () => {
    expect(tripBuilderQuerySchema.safeParse({
      driverId: "driver-1",
      pickupDate: "2026-02-13",
    }).success).toBe(true);
    expect(tripBuilderQuerySchema.safeParse({
      driverId: "driver-1",
      pickupDate: "2026-02-30",
    }).success).toBe(false);
    expect(tripBuilderCreateSchema.safeParse({
      requestId: "request-1",
      bookedCommitFingerprint: "a".repeat(64),
      driverId: "driver-1",
      pickupDate: "2026-02-13",
      loadIds: ["load-1", "load-1"],
      truckId: null,
      trailerId: null,
      candidateSelections: [],
    }).success).toBe(false);
    expect(tripBuilderCreateSchema.safeParse({
      requestId: "request-2",
      bookedCommitFingerprint: "b".repeat(64),
      driverId: "driver-1",
      pickupDate: "2026-02-13",
      loadIds: ["load-1"],
      truckId: null,
      trailerId: null,
      candidateSelections: [],
    }).success).toBe(true);
    expect(tripBuilderCreateSchema.safeParse({
      requestId: "request-3",
      bookedCommitFingerprint: "stale-preview",
      driverId: "driver-1",
      pickupDate: "2026-02-13",
      loadIds: ["load-1"],
      truckId: null,
      trailerId: null,
      candidateSelections: [],
    }).success).toBe(false);
  });

  it("keeps lifecycle targets, override reasons, and telemetry metadata bounded", () => {
    expect(tripReadySchema.safeParse({
      requestId: "ready-request",
      expectedVersion: 2,
      capacityOverrideReason: "Owner approved the measured seven-car deck limit.",
    }).success).toBe(true);
    expect(tripAmendSchema.safeParse({
      requestId: "amend-request",
      expectedVersion: 3,
      action: "reorder_stops",
      reason: "Receiver appointment changed.",
      stopIds: ["stop-1", "stop-1"],
    }).success).toBe(false);
    expect(tripExecutionSchema.safeParse({
      requestId: "execute-request",
      expectedVersion: 4,
      command: "arrive_stop",
      stopId: "stop-1",
      deviceId: "ios-1",
      clientTimestamp: "2026-08-21T20:00:00.000Z",
      location: { lat: 42.3314, lng: -83.0458 },
    }).success).toBe(true);
    expect(tripExecutionSchema.safeParse({
      requestId: "execute-request",
      expectedVersion: 4,
      command: "deliver_movement",
      stopId: "stop-1",
    }).success).toBe(false);
    expect(tripCompleteSchema.safeParse({
      requestId: "complete-request",
      expectedVersion: 9,
      actualMiles: -1,
    }).success).toBe(false);
  });
});
