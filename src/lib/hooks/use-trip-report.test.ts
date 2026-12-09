import { describe, expect, it } from "vitest";
import { TRIP_REPORT_ALL_FIELDS, TRIP_REPORT_PRESETS } from "../trip-report-presets";
import { tripReportKey } from "./trip-keys";
import { buildTripReportRequest } from "./use-trip-report";

describe("useTripReport contract", () => {
  it("requests one exact Trip and every preset field once", () => {
    const request = buildTripReportRequest("trip-2041");
    expect(request).toEqual({
      fields: [...TRIP_REPORT_ALL_FIELDS],
      filters: { tripId: "trip-2041" },
    });
    expect(new Set(request.fields).size).toBe(request.fields.length);
    for (const field of TRIP_REPORT_PRESETS.flatMap((preset) => preset.fields)) {
      expect(request.fields).toContain(field);
    }
  });

  it("isolates cached previews by exact Trip id", () => {
    expect(tripReportKey("trip-2041")).toEqual(["trip-report", "trip-2041"]);
    expect(tripReportKey("trip-2042")).not.toEqual(tripReportKey("trip-2041"));
  });
});
