import { describe, expect, it } from "vitest";
import {
  tripPlanningCandidatesKey,
  tripPlanningCandidatesUrl,
} from "./use-trip-planning-candidates";

describe("Trip planning candidate query contract", () => {
  it("scopes unassigned inventory and cursor pages explicitly", () => {
    const filters = { scope: "unassigned" as const, status: "Active" as const, limit: 50 };
    expect(tripPlanningCandidatesKey(filters)).toEqual([
      "trip-planning-candidates",
      filters,
    ]);
    expect(tripPlanningCandidatesUrl(filters, "candidate-next")).toBe(
      "/api/trips/planning-candidates?scope=unassigned&status=Active&limit=50&cursor=candidate-next"
    );
  });

  it("binds attached inventory to the exact Trip", () => {
    expect(tripPlanningCandidatesUrl({
      scope: "trip",
      tripId: "trip/id",
    }, null)).toBe(
      "/api/trips/planning-candidates?scope=trip&status=Active&limit=50&tripId=trip%2Fid"
    );
  });
});
