import { describe, expect, it } from "vitest";
import {
  effectiveLoadEquipment,
  effectiveLoadEquipmentSource,
  type EquipmentLink,
} from "./effective-load-equipment";

const driver: EquipmentLink = {
  truckId: "driver_truck",
  trailerId: "driver_trailer",
  truck: { id: "driver_truck", unitNumber: "D-1" },
  trailer: { id: "driver_trailer", unitNumber: "DT-1" },
};
const trip: EquipmentLink = {
  truckId: "trip_truck",
  trailerId: "trip_trailer",
  truck: { id: "trip_truck", unitNumber: "T-2" },
  trailer: { id: "trip_trailer", unitNumber: "TT-2" },
};

describe("effective load equipment", () => {
  it("uses driver profile links for a direct load", () => {
    expect(effectiveLoadEquipment({ driver })).toEqual(driver);
  });

  it("uses Trip equipment ahead of driver profile links", () => {
    expect(effectiveLoadEquipment({ trip, driver })).toEqual(trip);
    expect(effectiveLoadEquipmentSource({ trip })).toBe("trip");
  });

  it("returns an explicit empty rig when neither source is linked", () => {
    expect(effectiveLoadEquipment({})).toEqual({
      truckId: null,
      trailerId: null,
      truck: null,
      trailer: null,
    });
    expect(effectiveLoadEquipmentSource({})).toBe("driver");
  });
});
