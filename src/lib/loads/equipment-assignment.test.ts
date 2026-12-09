import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/advisory-lock", () => ({ takeAdvisoryXactLock: vi.fn(async () => {}) }));

import {
  fleetAssetAdvisoryLockKeysForSelections,
  lockDriverEquipmentRow,
} from "./equipment-assignment";

describe("driver equipment concurrency", () => {
  it("locks old and new assets once in deterministic order", () => {
    expect(fleetAssetAdvisoryLockKeysForSelections("org_1", [
      { truckId: "truck-z", trailerId: "trailer-a" },
      { truckId: "truck-a", trailerId: "trailer-z" },
    ])).toEqual([
      "org_1:fleet-asset:trailer:trailer-a",
      "org_1:fleet-asset:trailer:trailer-z",
      "org_1:fleet-asset:truck:truck-a",
      "org_1:fleet-asset:truck:truck-z",
    ]);
  });

  it("takes a tenant-scoped driver row lock before equipment reassignment", async () => {
    const queryRaw = vi.fn(async () => [{
      id: "driver_1",
      truckId: "truck_old",
      trailerId: null,
    }]);
    await expect(lockDriverEquipmentRow({ $queryRaw: queryRaw } as never, "org_1", "driver_1"))
      .resolves.toEqual({ id: "driver_1", truckId: "truck_old", trailerId: null });
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });
});
