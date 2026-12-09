import { describe, expect, it } from "vitest";
import { driverAuditSnapshot, driverAuditSelect } from "./driver-audit";

describe("driver audit snapshots", () => {
  it("captures every operator-editable profile field with stable date strings", () => {
    const row = {
      name: "Driver One",
      phone: "555-0100",
      email: "driver@example.com",
      licenseNumber: "DL-1",
      truckId: "truck_1",
      truckNumber: "101",
      trailerId: "trailer_1",
      trailerType: "Open",
      unitCount: 9,
      type: "Owner Operator",
      marginPercent: 20,
      fuelChargebackDefault: false,
      weeklyCarCapacity: 12,
      status: "Active",
      address: "1 Main St",
      notes: "Call before dispatch",
      operableOnly: true,
      hireDate: new Date("2026-03-04T00:00:00.000Z"),
    };

    expect(driverAuditSnapshot(row)).toEqual({
      ...row,
      hireDate: "2026-03-04T00:00:00.000Z",
    });
    expect(Object.keys(driverAuditSelect).sort()).toEqual(Object.keys(row).sort());
  });
});
