import { describe, expect, it } from "vitest";
import { tripOpportunityAcceptSchema } from "./opportunity-accept-contract";

const valid = {
  requestId: "request-1",
  expectedVersion: 7,
  sourceFingerprint: "a".repeat(64),
  loadId: "load-1",
};

describe("Trip opportunity acceptance contract", () => {
  it("accepts only the four authoritative acceptance fields", () => {
    expect(tripOpportunityAcceptSchema.parse(valid)).toEqual(valid);
    expect(tripOpportunityAcceptSchema.safeParse({ ...valid, reason: "bypass" }).success).toBe(false);
    expect(tripOpportunityAcceptSchema.safeParse({ ...valid, extra: true }).success).toBe(false);
  });

  it("rejects malformed versions, fingerprints, and entity ids", () => {
    expect(tripOpportunityAcceptSchema.safeParse({ ...valid, expectedVersion: -1 }).success).toBe(false);
    expect(tripOpportunityAcceptSchema.safeParse({ ...valid, sourceFingerprint: "A".repeat(64) }).success).toBe(false);
    expect(tripOpportunityAcceptSchema.safeParse({ ...valid, loadId: "" }).success).toBe(false);
  });
});
