import { describe, expect, it } from "vitest";
import { tripOpportunityEmptyState } from "./opportunity-empty-state";

function pool(overrides: Partial<Parameters<typeof tripOpportunityEmptyState>[0]> = {}) {
  return {
    consideredCount: 0,
    eligibleCount: 0,
    excludedCount: 0,
    exactEvaluatedCount: 0,
    exactCandidateLimit: 5,
    truncated: false,
    ...overrides,
  };
}

describe("Trip opportunity empty-state truth", () => {
  it("explains why organization-wide Ready freight can produce a zero-row Trip pool", () => {
    expect(tripOpportunityEmptyState(pool())).toEqual({
      heading: "No route-ready load in this Trip window",
      detail:
        "The board's Ready count is organization-wide. This Trip check additionally requires pickup and delivery inside its planned window, verified endpoint coordinates, and an exact vehicle manifest. Nothing was auto-added.",
    });
  });

  it("reports post-admission exclusions only when loads were actually considered", () => {
    expect(tripOpportunityEmptyState(pool({ consideredCount: 2, excludedCount: 2 }))).toEqual({
      heading: "No load currently clears every constraint",
      detail:
        "2 loads were excluded by appointments, custody, capacity, coordinates, or settlement truth. Nothing was auto-added.",
    });
  });

  it("uses singular copy for one considered exclusion", () => {
    expect(tripOpportunityEmptyState(pool({ consideredCount: 1, excludedCount: 1 })).detail)
      .toBe("1 load was excluded by appointments, custody, capacity, coordinates, or settlement truth. Nothing was auto-added.");
  });
});
