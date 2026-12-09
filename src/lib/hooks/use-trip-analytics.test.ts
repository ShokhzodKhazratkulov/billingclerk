import { describe, expect, it } from "vitest";
import { tripAnalyticsHref } from "./use-trip-analytics";

describe("tripAnalyticsHref", () => {
  it("uses the same encoded filter contract as the Trip board", () => {
    expect(tripAnalyticsHref({
      status: "Completed",
      driverId: "driver 1",
      plannedFrom: "2026-02-13T00:00:00.000Z",
      plannedTo: "2026-02-13T23:59:59.999Z",
    })).toBe(
      "/api/trips/analytics?status=Completed&driverId=driver+1&plannedFrom=2026-02-13T00%3A00%3A00.000Z&plannedTo=2026-02-13T23%3A59%3A59.999Z"
    );
  });

  it("does not add an empty query string", () => {
    expect(tripAnalyticsHref({})).toBe("/api/trips/analytics");
  });
});
