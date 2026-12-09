import { describe, expect, it } from "vitest";
import {
  tripOpportunityAlertAcceptSchema,
  tripOpportunityAlertActionSchema,
  tripOpportunityAlertListQuerySchema,
  tripOpportunityWatchDisableSchema,
  tripOpportunityWatchPutSchema,
} from "./opportunity-watch-contract";

const watch = {
  expectedVersion: null,
  cadenceMinutes: 60,
  maxIncrementalDistanceMeters: 200_000,
  minGrossPerIncrementalMileCents: 250,
  minConfirmedGrossCents: 50_000,
  minDeadheadReductionMeters: null,
  maxAlertsPerRun: 3,
  alertTtlMinutes: 1_440,
};

describe("Trip opportunity watch wire contracts", () => {
  it("accepts one bounded full-replacement watch configuration", () => {
    expect(tripOpportunityWatchPutSchema.parse(watch)).toEqual(watch);
    expect(tripOpportunityWatchPutSchema.safeParse({
      ...watch,
      cadenceMinutes: 14,
    }).success).toBe(false);
    expect(tripOpportunityWatchPutSchema.safeParse({
      ...watch,
      maxAlertsPerRun: 6,
    }).success).toBe(false);
  });

  it("rejects caller-supplied tenancy, actors, free text, and delivery channels", () => {
    for (const extra of [
      { orgId: "org-other" },
      { userId: "user-other" },
      { message: "find anything nearby" },
      { email: "dispatcher@example.test" },
      { delivery: "push" },
      { latitude: 40 },
      { customerName: "Customer" },
    ]) {
      expect(tripOpportunityWatchPutSchema.safeParse({ ...watch, ...extra }).success)
        .toBe(false);
    }
  });

  it("requires exact optimistic versions for disable/view/dismiss", () => {
    expect(tripOpportunityWatchDisableSchema.parse({ expectedVersion: 2 }))
      .toEqual({ expectedVersion: 2 });
    expect(tripOpportunityAlertActionSchema.parse({ expectedVersion: 3 }))
      .toEqual({ expectedVersion: 3 });
    expect(tripOpportunityAlertActionSchema.safeParse({
      expectedVersion: 3,
      status: "Accepted",
    }).success).toBe(false);
  });

  it("keeps accept strict and carries only request id plus alert CAS version", () => {
    expect(tripOpportunityAlertAcceptSchema.parse({
      requestId: "accept-alert-1",
      expectedVersion: 4,
    })).toEqual({ requestId: "accept-alert-1", expectedVersion: 4 });
    expect(tripOpportunityAlertAcceptSchema.safeParse({
      requestId: "accept-alert-1",
      expectedVersion: 4,
      loadId: "forged-load",
    }).success).toBe(false);
  });

  it("bounds and closes alert list filters", () => {
    expect(tripOpportunityAlertListQuerySchema.parse({})).toEqual({ limit: 25 });
    expect(tripOpportunityAlertListQuerySchema.parse({
      status: "Viewed",
      tripId: "trip-1",
      limit: "50",
    })).toEqual({ status: "Viewed", tripId: "trip-1", limit: 50 });
    expect(tripOpportunityAlertListQuerySchema.safeParse({ limit: 51 }).success)
      .toBe(false);
    expect(tripOpportunityAlertListQuerySchema.safeParse({ q: "free text" }).success)
      .toBe(false);
  });
});
