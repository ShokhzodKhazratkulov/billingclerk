import { describe, expect, it } from "vitest";
import {
  TRIP_SETTING_KEYS,
  parseTripSettingsRows,
  tripSettingsPatchSchema,
} from "./settings-contract";

describe("Trip settings storage boundary", () => {
  it("defaults an absent org to a fully dark Trip rollout", () => {
    expect(parseTripSettingsRows([])).toEqual({
      tripsEnabled: false,
      fleetAssetsEnabled: false,
      defaultOperationsView: "dispatch",
      capacityOverrideRoles: [],
      requirePtiForRelease: false,
      driverPayEnabled: false,
      invalidKeys: [],
    });
  });

  it("fails corrupt values closed and names every bad key", () => {
    const result = parseTripSettingsRows([
      { key: TRIP_SETTING_KEYS.tripsEnabled, value: "1" },
      { key: TRIP_SETTING_KEYS.fleetAssetsEnabled, value: "TRUE" },
      { key: TRIP_SETTING_KEYS.defaultOperationsView, value: "auto" },
      { key: TRIP_SETTING_KEYS.capacityOverrideRoles, value: '["owner","root"]' },
      { key: TRIP_SETTING_KEYS.requirePtiForRelease, value: "maybe" },
      { key: TRIP_SETTING_KEYS.driverPayEnabled, value: "yes" },
    ]);
    expect(result).toMatchObject({
      tripsEnabled: false,
      fleetAssetsEnabled: false,
      defaultOperationsView: "dispatch",
      capacityOverrideRoles: [],
      requirePtiForRelease: true,
      driverPayEnabled: false,
    });
    expect(result.invalidKeys.sort()).toEqual(Object.values(TRIP_SETTING_KEYS).sort());
  });

  it("accepts only the closed patch vocabulary and a non-empty patch", () => {
    expect(tripSettingsPatchSchema.safeParse({}).success).toBe(false);
    expect(tripSettingsPatchSchema.safeParse({ tripsEnabled: true, surprise: true }).success).toBe(false);
    expect(
      tripSettingsPatchSchema.parse({
        tripsEnabled: true,
        fleetAssetsEnabled: true,
        defaultOperationsView: "trips",
        capacityOverrideRoles: ["owner", "admin"],
        requirePtiForRelease: false,
        driverPayEnabled: false,
      })
    ).toBeTruthy();
  });

  it("allows the server-side Trip pay rollout switch after both-grain settlement ships", () => {
    expect(tripSettingsPatchSchema.safeParse({ driverPayEnabled: true }).success).toBe(true);
    expect(tripSettingsPatchSchema.safeParse({ driverPayEnabled: false }).success).toBe(true);
  });
});
