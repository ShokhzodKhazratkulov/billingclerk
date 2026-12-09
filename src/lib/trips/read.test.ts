import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { readTripDetail, readTripList, readUnplannedFreight } from "./read";

const at = new Date("2026-08-21T13:00:00.000Z");

function workspaceTrip(overrides: Record<string, unknown> = {}) {
  return {
    id: "trip-1",
    orgId: "org-a",
    tripNumber: "TRIP-000001",
    name: "Detroit run",
    status: "Planning",
    version: 2,
    driverId: "driver-1",
    truckId: "truck-1",
    trailerId: "trailer-1",
    dispatcherUserId: "user-1",
    plannedStartAt: at,
    plannedEndAt: new Date("2026-08-21T22:00:00.000Z"),
    actualStartAt: null,
    actualEndAt: null,
    startAnchorType: null,
    startAnchorName: null,
    startAnchorAddress: null,
    startAnchorLat: null,
    startAnchorLng: null,
    endAnchorType: null,
    endAnchorName: null,
    endAnchorAddress: null,
    endAnchorLat: null,
    endAnchorLng: null,
    plannedMiles: 412,
    actualMiles: null,
    releasedAt: null,
    driverAcknowledgedAt: null,
    allDeliveredAt: null,
    completedAt: null,
    cancelledAt: null,
    cancellationReason: null,
    settledOnSettlementId: null,
    createdAt: at,
    updatedAt: at,
    driver: { id: "driver-1", name: "Alex Driver", status: "Active" },
    truck: { id: "truck-1", unitNumber: "T-12", status: "Active" },
    trailer: {
      id: "trailer-1",
      unitNumber: "TR-7",
      status: "Active",
      nominalVehicleCapacity: 7,
    },
    stops: [{
      id: "stop-1",
      sequence: 1,
      name: "Detroit auction",
      city: "Detroit",
      state: "MI",
      purpose: "Pickup",
      status: "Planned",
      plannedArrivalAt: at,
    }],
    tripLoads: [{
      load: {
        id: "load-1",
        loadNumber: "L-100",
        customerName: "Broker A",
        status: "Pending",
        vehicleCount: 2,
        compensation: {
          id: "compensation-1",
          allocatedGrossCents: 125050,
          allocationStatus: "Confirmed",
          updatedAt: at,
        },
        operationsExceptions: [{ id: "exception-1" }],
      },
    }],
    compensations: [],
    ...overrides,
  };
}

type WorkspaceTrip = ReturnType<typeof workspaceTrip>;
type TripWhere = { orgId: string; id?: string; tripNumber?: string };

function readinessShape(row: WorkspaceTrip) {
  return {
    ...row,
    truck: { ...row.truck, archivedAt: null },
    trailer: { ...row.trailer, archivedAt: null },
    stops: row.stops.map((stop) => ({ id: stop.id, sequence: stop.sequence, status: stop.status })),
    movements: [],
    planningCandidates: [],
    tripLoads: [{
      loadId: "load-1",
      load: { settledOnSettlementId: null, driverWorkflow: null, assignedVehicles: [] },
    }],
  };
}

function closeoutShape() {
  return {
    actualMiles: null,
    movements: [],
    ptiInspections: [],
    tripLoads: [{
      loadId: "load-1",
      load: {
        loadNumber: "L-100",
        paymentMethod: "BILL",
        codCollection: null,
        inspections: [],
        operationsExceptions: [],
      },
    }],
  };
}

/**
 * A Trip table that answers `findFirst` the way Postgres does under the org
 * predicate: a row matches only when the caller's orgId matches AND the queried
 * identifier column matches. `readTripDetail` issues four ordered reads
 * (detail, readiness, closeout, route source), so each call is shaped by its
 * position. Build a fresh tx per read.
 */
function detailTx(table: WorkspaceTrip[]) {
  let call = 0;
  const shapes = [
    (row: WorkspaceTrip) => row,
    readinessShape,
    () => closeoutShape(),
    (row: WorkspaceTrip) => row,
  ];
  const findFirst = vi.fn(async ({ where }: { where: TripWhere }) => {
    const match = table.find((row) =>
      row.orgId === where.orgId &&
      (where.id != null ? row.id === where.id : row.tripNumber === where.tripNumber));
    const shape = shapes[call % shapes.length];
    call += 1;
    return match ? shape(match) : null;
  });
  const tx = {
    tripStop: { findMany: vi.fn().mockResolvedValue([]) },
    trip: { findFirst, findMany: vi.fn().mockResolvedValue([]) },
    driver: {
      findFirst: vi.fn().mockResolvedValue({ availabilityStatus: "Available" }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    tripLoad: { findMany: vi.fn().mockResolvedValue([]) },
    settlementLine: { findMany: vi.fn().mockResolvedValue([]) },
    ptiInspection: { findMany: vi.fn().mockResolvedValue([]) },
    orgConfig: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
    },
    document: {
      findMany: vi.fn().mockResolvedValue([{
        id: "doc-1",
        loadId: "load-1",
        filename: "ratecon.pdf",
        kind: "ratecon",
        source: "email",
        createdAt: at,
        gmailSource: { gmailConnectionId: "gmail 1", gmailThreadId: "thread/1" },
      }]),
    },
  } as unknown as Prisma.TransactionClient;
  return { tx, findFirst };
}

describe("Trip workspace reads", () => {
  it("returns canonical gross and applies tenant/status/driver/date filters", async () => {
    const findMany = vi.fn().mockResolvedValue([workspaceTrip()]);
    const tx = { trip: { findMany } } as unknown as Prisma.TransactionClient;

    const result = await readTripList(tx, "org-a", {
      status: "Planning",
      driverId: "driver-1",
      plannedFrom: "2026-08-21T00:00:00.000Z",
      plannedTo: "2026-08-21T23:59:59.999Z",
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      tripNumber: "TRIP-000001",
      grossCents: 125050,
      loadCount: 1,
      vehicleCount: 2,
      exceptionCount: 1,
      estimatedDriverPayCents: null,
    });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        orgId: "org-a",
        status: "Planning",
        driverId: "driver-1",
        plannedStartAt: {
          gte: new Date("2026-08-21T00:00:00.000Z"),
          lte: new Date("2026-08-21T23:59:59.999Z"),
        },
      },
    }));
  });

  it("returns null—not zero—when any load allocation is draft", async () => {
    const row = workspaceTrip({
      tripLoads: [{
        load: {
          id: "load-1",
          loadNumber: "L-100",
          customerName: "Broker A",
          status: "Pending",
          vehicleCount: 1,
          compensation: { allocatedGrossCents: 125050, allocationStatus: "Draft" },
          operationsExceptions: [],
        },
      }],
    });
    const tx = { trip: { findMany: vi.fn().mockResolvedValue([row]) } } as unknown as Prisma.TransactionClient;
    await expect(readTripList(tx, "org-a")).resolves.toMatchObject([{ grossCents: null }]);
  });

  it("projects only confirmed Trip compensation into the workspace", async () => {
    const tx = {
      trip: {
        findMany: vi.fn().mockResolvedValue([
          workspaceTrip({ compensations: [{ driverPayCents: 70_175 }] }),
        ]),
      },
    } as unknown as Prisma.TransactionClient;
    await expect(readTripList(tx, "org-a")).resolves.toMatchObject([
      { estimatedDriverPayCents: 70_175 },
    ]);
  });

  it("projects exact Billing and Gmail links into Trip detail", async () => {
    const { tx } = detailTx([workspaceTrip({ movements: [], commands: [] })]);

    const result = await readTripDetail(tx, "org-a", "trip-1");
    expect(result?.documents).toEqual([expect.objectContaining({
      billingHref: "/billing?load=load-1",
      emailHref: "/emails?account=gmail%201&thread_id=thread%2F1",
    })]);
    expect(result?.routeSourceFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(result?.readiness.checks.find(({ code }) => code === "pti")?.outcome).toBe("skipped");
  });
});

describe("Trip detail deep-link identifiers", () => {
  it("resolves the shared Trip code to the same detail the row id resolves", async () => {
    const row = workspaceTrip({ movements: [], commands: [] });
    const byId = detailTx([row]);
    const byCode = detailTx([row]);

    const fromId = await readTripDetail(byId.tx, "org-a", "trip-1");
    const fromCode = await readTripDetail(byCode.tx, "org-a", "TRIP-000001");

    expect(fromCode).toEqual(fromId);
    expect(fromCode?.id).toBe("trip-1");
    expect(byId.findFirst.mock.calls[0][0].where).toEqual({ orgId: "org-a", id: "trip-1" });
    expect(byCode.findFirst.mock.calls[0][0].where).toEqual({
      orgId: "org-a",
      tripNumber: "TRIP-000001",
    });
    // Readiness/closeout/route source follow the RESOLVED row id, not the code.
    for (const [{ where }] of byCode.findFirst.mock.calls.slice(1)) {
      expect(where).toEqual({ orgId: "org-a", id: "trip-1" });
    }
  });

  it("returns null for an unknown Trip code instead of matching loosely", async () => {
    const { tx, findFirst } = detailTx([workspaceTrip({ movements: [], commands: [] })]);

    await expect(readTripDetail(tx, "org-a", "TRIP-999999")).resolves.toBeNull();
    expect(findFirst).toHaveBeenCalledTimes(1);
    expect(findFirst.mock.calls[0][0].where).toEqual({
      orgId: "org-a",
      tripNumber: "TRIP-999999",
    });
  });

  it("does not resolve another tenant's identical Trip code", async () => {
    // Trip codes are per-org sequences: TRIP-000002 exists in BOTH orgs.
    const table = [
      workspaceTrip({ id: "trip-a", orgId: "org-a", tripNumber: "TRIP-000002", movements: [], commands: [] }),
      workspaceTrip({ id: "trip-b", orgId: "org-b", tripNumber: "TRIP-000002", movements: [], commands: [] }),
    ];

    const mine = await readTripDetail(detailTx(table).tx, "org-a", "TRIP-000002");
    expect(mine?.id).toBe("trip-a");

    const theirs = detailTx(table);
    await expect(readTripDetail(theirs.tx, "org-c", "TRIP-000002")).resolves.toBeNull();
    expect(theirs.findFirst.mock.calls[0][0].where).toEqual({
      orgId: "org-c",
      tripNumber: "TRIP-000002",
    });

    // The foreign row id is just as unreachable as the foreign code.
    await expect(readTripDetail(detailTx(table).tx, "org-a", "trip-b")).resolves.toBeNull();
  });
});

describe("unplanned freight eligibility", () => {
  it("explains eligible, active-Trip, started-workflow, payroll and direct-owner states", async () => {
    const base = {
      loadNumber: "L",
      customerName: "Broker",
      origin: "A",
      destination: "B",
      pickupDate: at,
      status: "Pending",
      vehicleCount: 1,
      settledOnSettlementId: null,
      compensation: { allocatedGrossCents: 50000, allocationStatus: "Confirmed" },
      driverId: null,
      tripLoads: [],
      driverWorkflow: null,
    };
    const rows = [
      { ...base, id: "eligible" },
      { ...base, id: "trip", tripLoads: [{ id: "membership" }] },
      { ...base, id: "workflow", driverWorkflow: { state: "Acknowledged" } },
      { ...base, id: "settled" },
      { ...base, id: "direct", driverId: "driver-1" },
    ];
    const tx = {
      load: { findMany: vi.fn().mockResolvedValue(rows) },
      settlementLine: { findMany: vi.fn().mockResolvedValue([{ loadId: "settled" }]) },
    } as unknown as Prisma.TransactionClient;

    const result = await readUnplannedFreight(tx, "org-a");
    expect(result.eligibleCount).toBe(1);
    expect(result.items.map((item) => [item.id, item.eligibility.code])).toEqual([
      ["eligible", "eligible"],
      ["trip", "already_in_trip"],
      ["workflow", "workflow_started"],
      ["settled", "already_settled"],
      ["direct", "directly_dispatched"],
    ]);
    expect(result.items.at(-1)?.eligibility.moveRequired).toBe(true);
  });
});
