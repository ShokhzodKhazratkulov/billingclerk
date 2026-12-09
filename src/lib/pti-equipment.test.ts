import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/advisory-lock", () => ({ takeAdvisoryXactLock: vi.fn(async () => {}) }));

import { PTI_EQUIPMENT_EMPTY_REASONS } from "@/lib/mobile/pti-contract";
import { assignedPtiEquipment, ptiEquipmentEmptyReason } from "./pti-equipment";

const actor = {
  orgId: "org_1",
  userId: "user_1",
  role: "driver",
  driverId: "driver_1",
} as const;

function txFixture(options: { trip?: boolean; direct?: boolean } = {}) {
  return {
    driver: {
      findFirst: vi.fn(async () => ({
        trailerType: null,
        truckId: "driver_truck",
        trailerId: "driver_trailer",
        truck: {
          unitNumber: "D-10",
          status: "Active",
          archivedAt: null,
        },
        trailer: {
          unitNumber: "DT-10",
          trailerType: "CarHauler",
          status: "Active",
          archivedAt: null,
        },
      })),
    },
    trip: {
      findMany: vi.fn(async () => options.trip ? [{
        id: "trip_1",
        truckId: "trip_truck",
        trailerId: "trip_trailer",
        truck: { unitNumber: "T-20" },
        trailer: { unitNumber: "TT-20", trailerType: "Hotshot" },
      }] : []),
    },
    load: {
      findMany: vi.fn(async () => options.direct ? [{ id: "load_1" }] : []),
    },
  };
}

describe("PTI equipment precedence", () => {
  beforeEach(() => vi.clearAllMocks());

  /**
   * OWNER RULING 2026-09-08: "PTI is when a driver inspects his truck and
   * trailer." A pre-trip is a DOT inspection of the rig, done before a shift
   * whether or not anything is dispatched — so the profile rig is offered with
   * no load and no trip in sight, and `assignedPtiEquipment` reads no Loads at
   * all. The previous behaviour (an active trip-free Load was REQUIRED) is what
   * let PTI tell a driver "No active load or trip" while his own Today screen
   * listed work.
   */
  it("offers the driver's profile rig with no load and no trip assigned", async () => {
    const tx = txFixture();
    const result = await assignedPtiEquipment(actor as never, tx as never);
    expect(result).toEqual([
      expect.objectContaining({
        id: "direct:driver_truck:driver_trailer",
        truckId: "driver_truck",
        trailerId: "driver_trailer",
        tripId: null,
      }),
    ]);
  });

  it("reads no Loads at all — dispatched work is not a term in the predicate", async () => {
    const tx = txFixture();
    await assignedPtiEquipment(actor as never, tx as never);
    expect(tx.load.findMany).not.toHaveBeenCalled();
  });

  it("keeps Trip equipment authoritative while also exposing the profile rig", async () => {
    const tx = txFixture({ trip: true });
    const result = await assignedPtiEquipment(actor as never, tx as never);
    expect(result.map(({ truckId, tripId }) => ({ truckId, tripId }))).toEqual([
      { truckId: "trip_truck", tripId: "trip_1" },
      { truckId: "driver_truck", tripId: null },
    ]);
  });

  it("offers nothing when the linked truck is archived or out of service", async () => {
    const tx = txFixture();
    tx.driver.findFirst = vi.fn(async () => ({
      trailerType: null,
      truckId: "driver_truck",
      trailerId: null,
      truck: { unitNumber: "D-10", status: "OutOfService", archivedAt: null },
      trailer: null,
    })) as never;
    expect(await assignedPtiEquipment(actor as never, tx as never)).toEqual([]);
  });
});

describe("ptiEquipmentEmptyReason — two causes, and only on the empty path", () => {
  /**
   * `no_active_job` was retired with the 2026-09-08 ruling; `unit_out_of_service`
   * was EARNED on 2026-09-09. A rig grounded by an OutOfService PTI defect falls
   * out of assignedPtiEquipment upstream (submitPti sets Truck.status), and
   * before this the driver got the generic "no rig assigned" slab with no way to
   * learn that the SHOP, not dispatch, is the fix (C-26).
   */
  function reasonTx(units: { truck?: string | null; trailer?: string | null }) {
    return {
      driver: {
        findFirst: vi.fn(async () => ({
          truck: units.truck === null ? null : { status: units.truck, archivedAt: null },
          trailer:
            units.trailer === null ? null : { status: units.trailer, archivedAt: null },
        })),
      },
    };
  }

  it("names no_truck_linked when nothing is linked", async () => {
    const tx = reasonTx({ truck: null, trailer: null });
    expect(await ptiEquipmentEmptyReason(actor as never, tx as never)).toBe(
      "no_truck_linked"
    );
  });

  it("names no_truck_linked when the linked rig is simply Active", async () => {
    const tx = reasonTx({ truck: "Active", trailer: "Active" });
    expect(await ptiEquipmentEmptyReason(actor as never, tx as never)).toBe(
      "no_truck_linked"
    );
  });

  it("names unit_out_of_service when the linked TRUCK is grounded", async () => {
    const tx = reasonTx({ truck: "OutOfService", trailer: "Active" });
    expect(await ptiEquipmentEmptyReason(actor as never, tx as never)).toBe(
      "unit_out_of_service"
    );
  });

  it("names unit_out_of_service when only the linked TRAILER is grounded", async () => {
    const tx = reasonTx({ truck: "Active", trailer: "OutOfService" });
    expect(await ptiEquipmentEmptyReason(actor as never, tx as never)).toBe(
      "unit_out_of_service"
    );
  });

  it("is the whole server vocabulary", () => {
    expect([...PTI_EQUIPMENT_EMPTY_REASONS]).toEqual([
      "no_truck_linked",
      "unit_out_of_service",
    ]);
  });
});
