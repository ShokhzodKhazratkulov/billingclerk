import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { mobileInspectionCreateSchema } from "./inspection-scope-contract";

const tripScope = {
  tripId: "trip-1",
  stopId: "stop-1",
  movementId: "movement-1",
};

describe("mobileInspectionCreateSchema", () => {
  it("stays safe to import through the Expo shared-source mapping", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/lib/mobile/inspection-scope-contract.ts"),
      "utf8"
    );
    for (const forbidden of [
      "server-only",
      "@prisma/client",
      "@/lib/db",
      "@/lib/with-org",
      "node:fs",
      "node:crypto",
    ]) {
      expect(source).not.toContain(forbidden);
    }
  });

  it("preserves the direct-load inspection request", () => {
    expect(
      mobileInspectionCreateSchema.safeParse({
        loadId: "load-1",
        vehicleId: "vehicle-1",
        phase: "Pickup",
      }).success
    ).toBe(true);
  });

  it("accepts only a complete explicit Trip execution scope", () => {
    expect(
      mobileInspectionCreateSchema.safeParse({
        loadId: "load-1",
        vehicleId: "vehicle-1",
        phase: "Delivery",
        tripScope,
      }).success
    ).toBe(true);
  });

  it("rejects a partial Trip scope", () => {
    expect(
      mobileInspectionCreateSchema.safeParse({
        loadId: "load-1",
        vehicleId: "vehicle-1",
        phase: "Pickup",
        tripScope: { tripId: "trip-1", stopId: "stop-1" },
      }).success
    ).toBe(false);
  });

  it("requires an exact vehicle for Trip capture", () => {
    expect(
      mobileInspectionCreateSchema.safeParse({
        loadId: "load-1",
        phase: "Pickup",
        tripScope,
      }).success
    ).toBe(false);
  });

  it("rejects undeclared authority fields at both levels", () => {
    expect(
      mobileInspectionCreateSchema.safeParse({
        loadId: "load-1",
        vehicleId: "vehicle-1",
        phase: "Pickup",
        driverId: "driver-2",
      }).success
    ).toBe(false);
    expect(
      mobileInspectionCreateSchema.safeParse({
        loadId: "load-1",
        vehicleId: "vehicle-1",
        phase: "Pickup",
        tripScope: { ...tripScope, orgId: "org-2" },
      }).success
    ).toBe(false);
  });
});
