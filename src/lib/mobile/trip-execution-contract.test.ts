import { describe, expect, it } from "vitest";
import {
  mobileTripExecutionOutcomeMatches,
  mobileTripExecutionReceiptSchema,
} from "./trip-execution-contract";

describe("mobile Trip receipt semantics", () => {
  it("allows both delivery outcomes only with their possible aggregate status", () => {
    expect(
      mobileTripExecutionOutcomeMatches("deliver_movement", {
        effect: "movement_delivered",
        status: "InProgress",
      })
    ).toBe(true);
    expect(
      mobileTripExecutionOutcomeMatches("deliver_movement", {
        effect: "all_delivered",
        status: "AllDelivered",
      })
    ).toBe(true);
    expect(
      mobileTripExecutionOutcomeMatches("deliver_movement", {
        effect: "movement_delivered",
        status: "AllDelivered",
      })
    ).toBe(false);
  });

  it("rejects a different command's effect even with a plausible status", () => {
    expect(
      mobileTripExecutionOutcomeMatches("arrive_stop", {
        effect: "stop_departed",
        status: "InProgress",
      })
    ).toBe(false);
  });

  it("rejects non-execution aggregate statuses at the wire boundary", () => {
    expect(() =>
      mobileTripExecutionReceiptSchema.parse({
        tripId: "trip-1",
        tripNumber: "T-1",
        status: "Completed",
        version: 5,
        effect: "all_delivered",
      })
    ).toThrow();
  });
});
