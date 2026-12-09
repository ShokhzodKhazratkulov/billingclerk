import { beforeEach, describe, expect, it, vi } from "vitest";

const withOrg = vi.fn();
vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => withOrg(...args),
}));

import { readMobileTripWork } from "./trip-work-server";

/**
 * Behavioural companion to `trip-work-server.test.ts`, which asserts the Prisma
 * `where` LITERALLY. That literal assertion is precisely what pinned the
 * missing status filter in place for a fortnight (D-2026-0908-33): it proved
 * the query was BUILT, never that it returns the right work. These cases run
 * rows through the reader instead. Kept in its own file because the sibling
 * suite is at the 600-line ceiling.
 */
const at = new Date("2026-08-23T12:00:00.000Z");

function directLoad(overrides: Record<string, unknown> = {}) {
  return {
    id: "load-1",
    driverId: "driver-1",
    loadNumber: "L-100",
    status: "Pending",
    origin: "Detroit, MI",
    destination: "Columbus, OH",
    originAddress: null,
    destinationAddress: null,
    originContact: null,
    destinationContact: null,
    originLat: null,
    originLng: null,
    destLat: null,
    destLng: null,
    pickupDate: at,
    deliveryDate: null,
    promisedDeliveryDate: at,
    customerName: "Customer A",
    pickupNotes: null,
    deliveryNotes: null,
    specialInstructions: null,
    delayReason: null,
    needsReview: false,
    paymentMethod: "BILL",
    compensation: null,
    codCollection: null,
    inspections: [],
    assignedVehicles: [],
    driverWorkflow: {
      driverId: "driver-1",
      state: "Acknowledged",
      vehicleId: null,
    },
    ...overrides,
  };
}

function installRows(directRows: unknown[]) {
  const directFindMany = vi.fn().mockResolvedValue(directRows);
  const tripFindMany = vi.fn().mockResolvedValue([]);
  withOrg.mockImplementation(
    async (_orgId: string, callback: (tx: unknown) => Promise<unknown>) =>
      callback({
        load: { findMany: directFindMany },
        trip: { findMany: tripFindMany },
      })
  );
  return { directFindMany, tripFindMany };
}

beforeEach(() => vi.clearAllMocks());

describe("readMobileTripWork — a closed load is not work", () => {
  /**
   * THE PRODUCTION ROW (D-2026-0908-33). Four writers set `Load.status` to
   * Delivered — the office PATCH, the Driver TMA deliver route, Trip execution
   * and the native workflow — and only the last of them also advances
   * `LoadWorkflow.state`. A driver who STARTS a load in the native app and has
   * it closed from anywhere else keeps a non-terminal workflow row forever, and
   * nothing reconciles it. With no status filter that row came back as Direct
   * work on every refresh; the driver saw two Route-queue rows he could not
   * open, over a box promising that a refresh would fix it.
   *
   * A load with NO workflow row never showed the bug (initialWorkflowState maps
   * Delivered → Completed), which is why every fixture stayed green.
   */
  it("drops a Delivered load whose persisted LoadWorkflow is still DeliveryInspected", async () => {
    const stale = directLoad({
      id: "load-stale",
      status: "Delivered",
      driverWorkflow: {
        driverId: "driver-1",
        state: "DeliveryInspected",
        vehicleId: "vehicle-1",
      },
    });
    installRows([directLoad(), stale]);

    const result = await readMobileTripWork({
      orgId: "org-1",
      driverId: "driver-1",
    });

    expect(result.directLoads.map((row) => row.id)).toEqual(["load-1"]);
  });

  it("drops a Cancelled load whose workflow row never moved", async () => {
    installRows([
      directLoad({
          id: "load-cancelled",
          status: "Cancelled",
          driverWorkflow: {
            driverId: "driver-1",
            state: "InTransit",
            vehicleId: "vehicle-1",
          },
        }),
    ]);

    const result = await readMobileTripWork({
      orgId: "org-1",
      driverId: "driver-1",
    });

    expect(result.directLoads).toEqual([]);
  });

  it("keeps an active load whose workflow row is mid-flight", async () => {
    installRows([
      directLoad({
          id: "load-live",
          status: "InTransit",
          driverWorkflow: {
            driverId: "driver-1",
            state: "InTransit",
            vehicleId: "vehicle-1",
          },
        }),
    ]);

    const result = await readMobileTripWork({
      orgId: "org-1",
      driverId: "driver-1",
    });

    expect(result.directLoads.map((row) => row.id)).toEqual(["load-live"]);
  });

  it("keeps an active load whose workflow row belongs to a REASSIGNED driver", async () => {
    // `projectDirectLoad` only trusts a persisted state written by this driver,
    // so a stale row from the previous driver must not close the work either.
    installRows([
      directLoad({
          id: "load-reassigned",
          status: "Pending",
          driverWorkflow: {
            driverId: "driver-other",
            state: "Completed",
            vehicleId: "vehicle-1",
          },
        }),
    ]);

    const result = await readMobileTripWork({
      orgId: "org-1",
      driverId: "driver-1",
    });

    expect(result.directLoads.map((row) => row.id)).toEqual(["load-reassigned"]);
  });
});
