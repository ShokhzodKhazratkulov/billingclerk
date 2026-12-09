import { describe, expect, it } from "vitest";
import { tripListHref } from "./use-trips";

describe("tripListHref", () => {
  it("emits the exact API query contract", () => {
    expect(
      tripListHref({
        status: "Planning",
        driverId: "driver 1",
        plannedFrom: "2026-08-21T00:00:00.000Z",
        plannedTo: "2026-08-21T23:59:59.999Z",
      })
    ).toBe(
      "/api/trips?status=Planning&driverId=driver+1&plannedFrom=2026-08-21T00%3A00%3A00.000Z&plannedTo=2026-08-21T23%3A59%3A59.999Z"
    );
  });

  it("does not mint an empty query string", () => {
    expect(tripListHref({})).toBe("/api/trips");
  });
});
