import { beforeEach, describe, expect, it, vi } from "vitest";

const withOrg = vi.fn();
vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => withOrg(...args),
}));

import {
  ACTIVE_WORK_PAGE_SIZE,
  ACTIVE_WORK_TRIP_STATUSES,
} from "./active-work";
import { MOBILE_TRIP_WORK_STATUSES } from "./trip-work-contract";
import { readMobileTripWork } from "./trip-work-server";

const at = new Date("2026-08-23T12:00:00.000Z");

function inspection(overrides: Record<string, unknown> = {}) {
  return {
    id: "inspection-1",
    loadId: "load-1",
    vehicleId: "vehicle-1",
    status: "Completed",
    pickupSignedAt: at,
    deliverySignedAt: at,
    pickupConditionNoDamageAt: at,
    deliveryConditionNoDamageAt: at,
    photos: [{ phase: "Pickup", angle: "front-left" }],
    ...overrides,
  };
}

function vehicle(overrides: Record<string, unknown> = {}) {
  return {
    id: "vehicle-1",
    position: 1,
    vehicleInfo: "2025 Ford F-150",
    rawVin: "1FTFW1E50NFA12345",
    normalizedVin: "1FTFW1E50NFA12345",
    vehicleType: "Truck",
    vehicleColor: "Blue",
    vehicleWeightLbs: 5_200,
    vehicleDimensions: "232x80x77",
    vehicleLotNumber: "A-17",
    needsReview: false,
    ...overrides,
  };
}

function load(overrides: Record<string, unknown> = {}) {
  return {
    id: "load-1",
    driverId: "driver-1",
    loadNumber: "L-100",
    status: "Pending",
    origin: "Detroit, MI",
    destination: "Columbus, OH",
    originAddress: "1 Origin Way",
    destinationAddress: "2 Delivery Road",
    originContact: "Origin desk",
    destinationContact: "Delivery desk",
    originLat: 42.33,
    originLng: -83.05,
    destLat: 39.96,
    destLng: -82.99,
    pickupDate: at,
    deliveryDate: null,
    promisedDeliveryDate: at,
    customerName: "Customer A",
    pickupNotes: "Gate 2",
    deliveryNotes: null,
    specialInstructions: "Call ahead",
    delayReason: null,
    needsReview: false,
    paymentMethod: "BILL",
    compensation: {
      allocationStatus: "Confirmed",
      allocatedGrossCents: 100_000,
      driverPayCents: 65_000,
    },
    codCollection: {
      id: "should-not-leak-on-bill",
      driverId: "driver-other",
      amountCents: 100_000,
      outcome: "full",
      note: "historical",
      collectedOn: at,
      reportedAt: at,
      acknowledgedAt: null,
    },
    inspections: [inspection()],
    ...overrides,
  };
}

function directLoad(overrides: Record<string, unknown> = {}) {
  return {
    ...load(),
    assignedVehicles: [vehicle()],
    driverWorkflow: {
      driverId: "driver-1",
      state: "Acknowledged",
      vehicleId: "vehicle-1",
    },
    ...overrides,
  };
}

function trip(overrides: Record<string, unknown> = {}) {
  const codLoad = load({
    id: "load-cod",
    loadNumber: "COD-9",
    paymentMethod: "COD",
    compensation: {
      allocationStatus: "Confirmed",
      allocatedGrossCents: 120_500,
      driverPayCents: 80_000,
    },
    codCollection: {
      id: "cod-1",
      driverId: "driver-1",
      amountCents: 120_500,
      outcome: "full",
      note: null,
      collectedOn: at,
      reportedAt: at,
      acknowledgedAt: null,
    },
    inspections: [
      inspection({ id: "inspection-cod", loadId: "load-cod" }),
    ],
  });
  return {
    id: "trip-1",
    tripNumber: "TRIP-000001",
    name: "Detroit to Columbus",
    status: "Released",
    version: 4,
    plannedStartAt: at,
    plannedEndAt: at,
    actualStartAt: null,
    actualEndAt: null,
    releasedAt: at,
    driverAcknowledgedAt: null,
    allDeliveredAt: null,
    plannedMiles: 205,
    actualMiles: null,
    startAnchorType: "yard",
    startAnchorName: "Detroit yard",
    startAnchorAddress: "10 Yard Lane",
    startAnchorLat: 42.3,
    startAnchorLng: -83.1,
    endAnchorType: null,
    endAnchorName: null,
    endAnchorAddress: null,
    endAnchorLat: null,
    endAnchorLng: null,
    truck: { id: "truck-1", unitNumber: "T-12", status: "Active" },
    trailer: {
      id: "trailer-1",
      unitNumber: "TR-7",
      status: "Active",
      nominalVehicleCapacity: 7,
    },
    compensations: [{ driverPayCents: 90_000 }],
    stops: [
      {
        id: "stop-1",
        sequence: 1,
        locationType: "Auction",
        purpose: "Pickup",
        name: "Detroit auction",
        address: "1 Origin Way",
        city: "Detroit",
        state: "MI",
        postalCode: "48201",
        contactName: "Gate",
        contactPhone: "555-0100",
        latitude: 42.33,
        longitude: -83.05,
        appointmentStart: at,
        appointmentEnd: null,
        plannedArrivalAt: at,
        actualArrivalAt: null,
        actualDepartureAt: null,
        status: "Planned",
        driverNotes: null,
        exceptionReason: null,
      },
    ],
    movements: [
      {
        id: "movement-1",
        tripLoadId: "trip-load-1",
        loadId: "load-cod",
        vehicleId: "vehicle-1",
        pickupStopId: "stop-1",
        deliveryStopId: "stop-2",
        status: "Planned",
        deckPosition: "upper-1",
        loadingSequence: 1,
        unloadingSequence: 1,
        capacityUnits: 1,
        pickedUpAt: null,
        deliveredAt: null,
        exceptionCode: null,
        exceptionNote: null,
        vehicle: vehicle(),
      },
    ],
    tripLoads: [{ id: "trip-load-1", addedAt: at, load: codLoad }],
    ...overrides,
  };
}

function installRows(directRows: unknown[], tripRows: unknown[]) {
  const directFindMany = vi.fn().mockResolvedValue(directRows);
  const tripFindMany = vi.fn().mockResolvedValue(tripRows);
  withOrg.mockImplementation(
    async (
      _orgId: string,
      callback: (tx: unknown) => Promise<unknown>
    ) =>
      callback({
        load: { findMany: directFindMany },
        trip: { findMany: tripFindMany },
      })
  );
  return { directFindMany, tripFindMany };
}

beforeEach(() => vi.clearAllMocks());

describe("readMobileTripWork", () => {
  it("reads Direct and Trip work in one Repeatable Read snapshot with one execution-owner cutover", async () => {
    const { directFindMany, tripFindMany } = installRows(
      [directLoad()],
      [trip()]
    );

    const result = await readMobileTripWork({
      orgId: "org-1",
      driverId: "driver-1",
    });

    expect(withOrg).toHaveBeenCalledWith(
      "org-1",
      expect.any(Function),
      { isolationLevel: "RepeatableRead" }
    );
    expect(withOrg).toHaveBeenCalledTimes(1);

    const directWhere = directFindMany.mock.calls[0][0].where;
    const tripWhere = tripFindMany.mock.calls[0][0].where;
    // Asserting the `where` LITERALLY is exactly how the missing status filter
    // stayed pinned for a fortnight (D-2026-0908-33), so the shape below is
    // paired with the behavioural cases further down: a literal assertion
    // proves the query was built, never that it returns the right work.
    expect(directWhere).toEqual({
      orgId: "org-1",
      driverId: "driver-1",
      status: { notIn: ["Delivered", "Cancelled"] },
      tripLoads: {
        none: {
          removedAt: null,
          trip: {
            orgId: "org-1",
            status: { in: [...ACTIVE_WORK_TRIP_STATUSES] },
          },
        },
      },
    });
    expect(directFindMany.mock.calls[0][0].take).toBe(ACTIVE_WORK_PAGE_SIZE);
    expect(tripWhere).toEqual({
      orgId: "org-1",
      driverId: "driver-1",
      status: { in: [...MOBILE_TRIP_WORK_STATUSES] },
    });
    const directSelect = directFindMany.mock.calls[0][0].select;
    const tripSelect = tripFindMany.mock.calls[0][0].select;
    expect(directSelect).toMatchObject({
      compensation: {
        select: {
          allocationStatus: true,
          allocatedGrossCents: true,
          driverPayCents: true,
        },
      },
      codCollection: {
        select: { amountCents: true, outcome: true, collectedOn: true },
      },
      assignedVehicles: {
        where: { voidedAt: null },
        select: {
          id: true,
          rawVin: true,
          normalizedVin: true,
          vehicleWeightLbs: true,
        },
      },
      inspections: {
        select: {
          id: true,
          loadId: true,
          vehicleId: true,
          pickupSignedAt: true,
          deliverySignedAt: true,
          photos: { select: { phase: true, angle: true } },
        },
      },
    });
    expect(tripSelect).toMatchObject({
      stops: {
        select: {
          id: true,
          sequence: true,
          contactName: true,
          latitude: true,
          actualArrivalAt: true,
          status: true,
          exceptionReason: true,
        },
      },
      movements: {
        where: { removedAt: null },
        select: {
          id: true,
          tripLoadId: true,
          loadId: true,
          vehicleId: true,
          pickupStopId: true,
          deliveryStopId: true,
          status: true,
          capacityUnits: true,
          exceptionCode: true,
          vehicle: {
            select: {
              id: true,
              rawVin: true,
              normalizedVin: true,
              vehicleLotNumber: true,
            },
          },
        },
      },
      tripLoads: {
        where: { removedAt: null },
        select: {
          id: true,
          addedAt: true,
          load: {
            select: {
              driverId: true,
              paymentMethod: true,
              compensation: {
                select: {
                  allocatedGrossCents: true,
                  driverPayCents: true,
                },
              },
              codCollection: { select: { amountCents: true } },
              inspections: { select: { vehicleId: true } },
            },
          },
        },
      },
    });

    expect(result.directLoads[0]).toMatchObject({
      kind: "direct",
      driverPayCents: 65_000,
      cod: { required: false, amountDueCents: null, collection: null },
      workflow: { state: "Acknowledged", vehicleId: "vehicle-1" },
      inspections: [
        {
          id: "inspection-1",
          pickupSignedAt: at.toISOString(),
          photos: [{ phase: "Pickup", angle: "front-left" }],
        },
      ],
    });
    expect(result.trips[0]).toMatchObject({
      id: "trip-1",
      status: "Released",
      driverPayCents: 90_000,
      stops: [
        {
          id: "stop-1",
          sequence: 1,
          contactName: "Gate",
          latitude: 42.33,
          status: "Planned",
        },
      ],
      movements: [
        {
          id: "movement-1",
          tripLoadId: "trip-load-1",
          loadId: "load-cod",
          pickupStopId: "stop-1",
          deckPosition: "upper-1",
          vehicle: {
            id: "vehicle-1",
            rawVin: "1FTFW1E50NFA12345",
            vinLast6: "A12345",
            vehicleWeightLbs: 5_200,
          },
        },
      ],
      loads: [
        {
          tripLoadId: "trip-load-1",
          id: "load-cod",
          assignmentMatchesTripDriver: true,
          cod: {
            required: true,
            amountDueCents: 120_500,
            collection: {
              id: "cod-1",
              amountCents: 120_500,
              collectedOn: "2026-08-23",
            },
          },
          inspections: [{ id: "inspection-cod", vehicleId: "vehicle-1" }],
        },
      ],
    });
  });

  it("never falls an active Trip child back to Direct after two-driver assignment drift", async () => {
    const { directFindMany, tripFindMany } = installRows([], []);

    const result = await readMobileTripWork({
      orgId: "org-1",
      driverId: "driver-a",
    });

    expect(directFindMany.mock.calls[0][0].where).toMatchObject({
      orgId: "org-1",
      driverId: "driver-a",
      status: { notIn: ["Delivered", "Cancelled"] },
      tripLoads: {
        none: {
          removedAt: null,
          trip: {
            orgId: "org-1",
            status: { in: [...ACTIVE_WORK_TRIP_STATUSES] },
          },
        },
      },
    });
    expect(
      directFindMany.mock.calls[0][0].where.tripLoads.none.trip
    ).not.toHaveProperty("driverId");
    expect(tripFindMany.mock.calls[0][0].where).toMatchObject({
      orgId: "org-1",
      driverId: "driver-a",
      status: { in: [...MOBILE_TRIP_WORK_STATUSES] },
    });
    expect(result).toEqual({ directLoads: [], trips: [] });
  });

  it("projects child assignment drift without exposing either driver id", async () => {
    const reassigned = trip();
    reassigned.tripLoads[0].load.driverId = "driver-other";
    installRows([], [reassigned]);

    const result = await readMobileTripWork({
      orgId: "org-1",
      driverId: "driver-1",
    });

    expect(result.trips[0].loads[0].assignmentMatchesTripDriver).toBe(false);
    expect(result.trips[0].loads[0]).not.toHaveProperty("driverId");
    expect(result.trips[0]).not.toHaveProperty("driverId");
  });

  it("never emits customer gross for BILL freight or repeats child Load pay", async () => {
    installRows([directLoad()], [trip()]);

    const result = await readMobileTripWork({
      orgId: "org-1",
      driverId: "driver-1",
    });

    expect(result.directLoads[0]).not.toHaveProperty("grossCents");
    expect(result.directLoads[0]).not.toHaveProperty("grossRateCents");
    expect(result.trips[0].loads[0]).not.toHaveProperty("driverPayCents");
    expect(JSON.stringify(result)).not.toMatch(/gross(?:Rate)?Cents/i);
  });

  it("ignores a stale workflow owned by another driver", async () => {
    installRows([
      directLoad({
        status: "Pending",
        inspections: [],
        driverWorkflow: {
          driverId: "driver-other",
          state: "DeliveryInspected",
          vehicleId: "vehicle-1",
        },
      }),
    ], []);

    const result = await readMobileTripWork({
      orgId: "org-1",
      driverId: "driver-1",
    });

    expect(result.directLoads[0].workflow).toMatchObject({
      state: "Assigned",
      nextCommand: "acknowledge",
      vehicleId: null,
    });
  });

  it("fails closed instead of serializing fractional cents", async () => {
    installRows([
      directLoad({
        compensation: {
          allocationStatus: "Confirmed",
          allocatedGrossCents: 100_000,
          driverPayCents: 12.5,
        },
      }),
    ], []);

    await expect(
      readMobileTripWork({ orgId: "org-1", driverId: "driver-1" })
    ).rejects.toThrow("driverPayCents must be a non-negative integer cents value");
  });
});
