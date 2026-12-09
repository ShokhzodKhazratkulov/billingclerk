import { describe, expect, it } from "vitest";
import {
  TRIP_PILOT_LOAD_ROUTES,
  TRIP_PILOT_EXPECTED_TRIP_COUNT,
  TRIP_PILOT_EXPECTED_TRIP_STOP_COUNT,
  TRIP_PILOT_ORG_ID,
  TRIP_PILOT_ROUTE_LOCATIONS,
} from "./pilot-route-fixtures";

describe("isolated Trip Pilot route fixtures", () => {
  it("can seed every endpoint exactly once without referencing the default org", () => {
    expect(TRIP_PILOT_ORG_ID).toBe("org_trip_pilot");
    expect(TRIP_PILOT_ORG_ID).not.toBe("org_default");
    expect(TRIP_PILOT_EXPECTED_TRIP_COUNT).toBe(2);
    expect(TRIP_PILOT_EXPECTED_TRIP_STOP_COUNT).toBe(12);
    expect(new Set(TRIP_PILOT_LOAD_ROUTES.map(({ loadNumber }) => loadNumber)).size)
      .toBe(TRIP_PILOT_LOAD_ROUTES.length);
    for (const route of TRIP_PILOT_LOAD_ROUTES) {
      expect(TRIP_PILOT_ROUTE_LOCATIONS[route.origin]).toBeDefined();
      expect(TRIP_PILOT_ROUTE_LOCATIONS[route.destination]).toBeDefined();
    }
  });

  it("keeps every sample point inside the intended Texas/Oklahoma pilot region", () => {
    for (const location of Object.values(TRIP_PILOT_ROUTE_LOCATIONS)) {
      expect(location.latitude).toBeGreaterThanOrEqual(25);
      expect(location.latitude).toBeLessThanOrEqual(37);
      expect(location.longitude).toBeGreaterThanOrEqual(-104);
      expect(location.longitude).toBeLessThanOrEqual(-94);
      expect(location.address).toContain("Sample location");
    }
  });
});
