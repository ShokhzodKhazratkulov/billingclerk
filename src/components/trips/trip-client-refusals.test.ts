import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RequestJsonError } from "@/lib/hooks/request-json";
import {
  firstTripRefusal,
  tripDrawerHeading,
  tripRefusal,
} from "./trip-client-refusals";

const CUSTODY_SENTENCE =
  "Sign the complete pickup inspection for this vehicle before recording pickup.";

describe("tripRefusal", () => {
  it("keeps the server's own sentence and code for every execute refusal", () => {
    // The exact shape /api/trips/[id]/execute answers with (src/lib/trips/http.ts).
    for (const [code, message] of [
      ["trip_custody_blocked", CUSTODY_SENTENCE],
      ["stop_state_conflict", "Arrive at this stop before marking it departed."],
      ["movement_state_conflict", "This movement must be Planned before pickup."],
      ["trip_not_in_progress", "Start the Trip before moving freight."],
      ["trip_driver_mismatch", "This Trip is assigned to another driver."],
      ["trip_version_conflict", "The Trip changed concurrently. Refresh and try again."],
    ] as const) {
      const refusal = tripRefusal(new RequestJsonError(message, 409, code));
      expect(refusal).toEqual({ message, code, status: 409 });
    }
  });

  it("never renders an empty refusal", () => {
    expect(tripRefusal(new RequestJsonError("   ", 409, "x"))?.message).toContain(
      "This Trip action failed"
    );
    expect(tripRefusal("not an error")?.message).toContain("This Trip action failed");
    expect(tripRefusal(null)).toBeNull();
    expect(tripRefusal(undefined)).toBeNull();
  });

  it("takes the first populated mutation error", () => {
    expect(firstTripRefusal([null, undefined, null])).toBeNull();
    expect(
      firstTripRefusal([null, new RequestJsonError(CUSTODY_SENTENCE, 409, "trip_custody_blocked")])
        ?.code
    ).toBe("trip_custody_blocked");
  });
});

describe("tripDrawerHeading", () => {
  it("reports a missing Trip instead of loading forever", () => {
    expect(
      tripDrawerHeading({
        tripNumber: undefined,
        error: new RequestJsonError("Trip not found", 404, null),
      })
    ).toBe("Trip not found");
  });

  it("reports other failures as unavailable", () => {
    expect(
      tripDrawerHeading({
        tripNumber: undefined,
        error: new RequestJsonError("Failed to fetch Trip", 500, null),
      })
    ).toBe("Trip unavailable");
    expect(
      tripDrawerHeading({ tripNumber: null, error: new Error("Network error.") })
    ).toBe("Trip unavailable");
  });

  it("is the drawer header's only source of truth", () => {
    // Red before the fix: the header hardcoded `trip?.tripNumber ?? "Loading…"`,
    // which pins an unresolvable deep link on "Loading…" forever.
    const source = readFileSync(new URL("./trip-detail-drawer.tsx", import.meta.url), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .replace(/^\s*\/\/.*$/gm, "");

    expect(source).toContain(
      "tripDrawerHeading({ tripNumber: trip?.tripNumber, error: tripQuery.error })"
    );
    expect(source).not.toContain('trip?.tripNumber ?? "Loading…"');
  });

  it("keeps loading and loaded headings unchanged", () => {
    expect(tripDrawerHeading({ tripNumber: undefined, error: null })).toBe("Loading…");
    expect(tripDrawerHeading({ tripNumber: "TRIP-1042", error: null })).toBe("TRIP-1042");
    // Stale-but-present data outranks a background refetch failure.
    expect(
      tripDrawerHeading({ tripNumber: "TRIP-1042", error: new Error("boom") })
    ).toBe("TRIP-1042");
  });
});
