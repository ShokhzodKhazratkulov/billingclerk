import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireMobileContext = vi.fn();
const withOrg = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/mobile/context", () => ({
  requireMobileContext: (...args: unknown[]) => requireMobileContext(...args),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => withOrg(...args),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => captureError(...args),
}));

import { GET } from "./route";

const baseContext = {
  userId: "user-1",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
  driverId: "driver-1",
};

const row = {
  id: "load-1",
  loadNumber: "BC-1",
  status: "Pending",
  origin: "Newark, NJ",
  destination: "Richmond, VA",
  originAddress: null,
  destinationAddress: null,
  originContact: null,
  destinationContact: null,
  pickupDate: null,
  deliveryDate: null,
  promisedDeliveryDate: null,
  vehicleInfo: "2024 BMW X5",
  vehicleColor: null,
  vehicleType: null,
  vin: null,
  customerName: "Broker",
  pickupNotes: null,
  deliveryNotes: null,
  specialInstructions: null,
  delayReason: null,
  paymentMethod: "COD",
  driver: { id: "driver-1", name: "Driver", phone: null },
  financials: {
    grossRate: 100_000,
    driverPay: 65_000,
    invoiceStatus: "Pending",
    dueDate: null,
    paidAmountCents: null,
  },
  assignedVehicles: [],
  inspections: [],
  driverWorkflow: null,
  operationsExceptions: [],
};

/** More than one vehicle, each carrying a VIN: the shape the redaction is for. */
const vinRow = {
  ...row,
  id: "load-2",
  vin: "1G1ZD5ST8LF051234",
  assignedVehicles: [
    {
      id: "vehicle-a",
      vehicleInfo: "2020 Chevrolet Malibu",
      rawVin: "1G1ZD5ST8LF051234",
      vehicleColor: "Summit White",
    },
    {
      id: "vehicle-b",
      vehicleInfo: "2018 Ford Fusion",
      rawVin: "3FA6P0H74JR147890",
      vehicleColor: "Magnetic Gray",
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  requireMobileContext.mockResolvedValue(baseContext);
});

describe("GET /api/mobile/v1/loads", () => {
  it("enforces driver ownership in the database query and withholds gross/invoice fields", async () => {
    const findMany = vi.fn(async () => [row]);
    withOrg.mockImplementation((_orgId, callback) => callback({ load: { findMany } }));

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          orgId: "org-1",
          driverId: "driver-1",
          tripLoads: expect.objectContaining({ none: expect.objectContaining({ removedAt: null }) }),
        }),
        take: 200,
      })
    );
    expect(body.loads[0]).toEqual(
      expect.objectContaining({
        driverPayCents: 65_000,
        codAmountCents: 100_000,
        grossRateCents: null,
        invoiceStatus: null,
        dueDate: null,
        paidAmountCents: null,
        workflow: expect.objectContaining({
          state: "Assigned",
          nextCommand: "acknowledge",
        }),
      })
    );
  });

  it("keeps office access tenant-scoped while returning gross and invoice fields", async () => {
    requireMobileContext.mockResolvedValue({
      ...baseContext,
      role: "accountant",
      driverId: null,
    });
    const findMany = vi.fn(async () => [row]);
    withOrg.mockImplementation((_orgId, callback) => callback({ load: { findMany } }));

    const response = await GET();
    const body = await response.json();

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          orgId: "org-1",
          tripLoads: expect.objectContaining({ none: expect.objectContaining({ removedAt: null }) }),
        }),
      })
    );
    expect(body.loads[0]).toEqual(
      expect.objectContaining({
        grossRateCents: 100_000,
        invoiceStatus: "Pending",
      })
    );
  });

  it("sends a driver the whole VIN, and the last six beside it", async () => {
    const findMany = vi.fn(async () => [vinRow]);
    withOrg.mockImplementation((_orgId, callback) => callback({ load: { findMany } }));

    const response = await GET();
    const body = await response.json();
    const load = body.loads[0];

    expect(load.vin).toBe("1G1ZD5ST8LF051234");
    expect(load.vinLast6).toBe("051234");
    expect(load.vehicles).toEqual([
      {
        id: "vehicle-a",
        vehicleInfo: "2020 Chevrolet Malibu",
        vehicleColor: "Summit White",
        rawVin: "1G1ZD5ST8LF051234",
        vinLast6: "051234",
        exception: null,
      },
      {
        id: "vehicle-b",
        vehicleInfo: "2018 Ford Fusion",
        vehicleColor: "Magnetic Gray",
        rawVin: "3FA6P0H74JR147890",
        vinLast6: "147890",
        exception: null,
      },
    ]);
    // Both forms travel. Seventeen characters is what a gate pass, a bill of
    // lading and a damage claim are matched on; the last six is how a dense
    // manifest row names a car. Withholding the full VIN belongs to exactly one
    // SURFACE — the observed-VIN sheet — and that is enforced in the client by
    // apps/mobile/src/components/vin-capture-blindness.test.ts, not here. A
    // role check at this layer is what previously blinded the driver everywhere.
    expect(JSON.stringify(body)).toContain("1G1ZD5ST8LF051234");
    expect(JSON.stringify(body)).toContain("3FA6P0H74JR147890");
  });

  it("attaches a vehicle's own exception so the app can name what is blocking", async () => {
    const waivedAt = new Date("2026-08-14T12:30:00.000Z");
    const findMany = vi.fn(async () => [
      {
        ...vinRow,
        operationsExceptions: [
          {
            id: "exception-1",
            vehicleId: "vehicle-b",
            code: "VehicleMissing",
            status: "Acknowledged",
            summary: "Not at this facility",
            reportedAt: new Date("2026-08-14T11:00:00.000Z"),
            waivedAt,
            waiveReason: "Auction will release it on the next run",
          },
        ],
      },
    ]);
    withOrg.mockImplementation((_orgId, callback) => callback({ load: { findMany } }));

    const response = await GET();
    const body = await response.json();
    const [first, second] = body.loads[0].vehicles;

    expect(first.exception).toBeNull();
    expect(second.exception).toEqual(
      expect.objectContaining({
        code: "VehicleMissing",
        waivedAt: waivedAt.toISOString(),
        waiveReason: "Auction will release it on the next run",
      })
    );
  });

  it("splits load-level exceptions from vehicle-scoped ones without double-counting", async () => {
    const reportedAt = new Date("2026-08-14T09:00:00.000Z");
    const findMany = vi.fn(async () => [
      {
        ...vinRow,
        operationsExceptions: [
          {
            id: "exception-load",
            vehicleId: null,
            code: "GateClosed",
            status: "Open",
            summary: "Terminal gate closed until 06:00",
            reportedAt,
            waivedAt: null,
            waiveReason: null,
          },
          {
            id: "exception-vehicle",
            vehicleId: "vehicle-b",
            code: "VehicleMissing",
            status: "Open",
            summary: "Not at this facility",
            reportedAt,
            waivedAt: null,
            waiveReason: null,
          },
        ],
      },
    ]);
    withOrg.mockImplementation((_orgId, callback) => callback({ load: { findMany } }));

    const response = await GET();
    const body = await response.json();
    const load = body.loads[0];

    // The load-level row REACHES the phone at all. It used to be dropped in the
    // query, so a driver whose whole stop was blocked saw nothing naming why.
    expect(load.loadExceptions).toEqual([
      expect.objectContaining({ id: "exception-load", code: "GateClosed" }),
    ]);
    // `vehicleId` is not on the emitted shape — it is null by definition here,
    // and a field that is always null invites a consumer to test it.
    expect(load.loadExceptions[0]).not.toHaveProperty("vehicleId");
    // Exactly one, on the right car, and the load-level row is not inherited by
    // any vehicle. This is the no-double-counting half.
    expect(load.vehicles.map((vehicle: { exception: unknown }) => vehicle.exception)).toEqual([
      null,
      expect.objectContaining({ id: "exception-vehicle" }),
    ]);
  });

  it("asks the database for load-level exceptions instead of filtering them away", async () => {
    const findMany = vi.fn(async () => [row]);
    withOrg.mockImplementation((_orgId, callback) => callback({ load: { findMany } }));

    await GET();

    // The split belongs in the serializer. A `where` here cannot be undone
    // downstream: the rows never leave the database, which is exactly how these
    // exceptions went missing.
    const [[query]] = findMany.mock.calls as unknown as [
      [{ select: { operationsExceptions: Record<string, unknown> } }],
    ];
    expect(query.select.operationsExceptions).not.toHaveProperty("where");
    // Still newest-first, which is what makes the per-vehicle `.find` pick the
    // CURRENT exception rather than an arbitrary one.
    expect(query.select.operationsExceptions).toMatchObject({
      orderBy: { reportedAt: "desc" },
    });
  });

  it("keeps the full VIN for office roles that need it", async () => {
    requireMobileContext.mockResolvedValue({
      ...baseContext,
      role: "dispatcher",
      driverId: null,
    });
    const findMany = vi.fn(async () => [vinRow]);
    withOrg.mockImplementation((_orgId, callback) => callback({ load: { findMany } }));

    const response = await GET();
    const body = await response.json();
    const load = body.loads[0];

    expect(load.vin).toBe("1G1ZD5ST8LF051234");
    expect(load.vinLast6).toBe("051234");
    expect(load.vehicles[1]).toEqual(
      expect.objectContaining({ rawVin: "3FA6P0H74JR147890", vinLast6: "147890" })
    );
  });

  it("searches across the whole archive by load number or VIN when q is provided", async () => {
    const findMany = vi.fn(async () => [row]);
    withOrg.mockImplementation((_orgId, callback) => callback({ load: { findMany } }));

    const request = new NextRequest("https://example.com/api/mobile/v1/loads?q=00407268");
    const response = await GET(request);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.loads).toHaveLength(1);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          orgId: "org-1",
          OR: expect.arrayContaining([
            { id: "00407268" },
            { loadNumber: { contains: "00407268", mode: "insensitive" } },
            { vin: { contains: "00407268", mode: "insensitive" } },
          ]),
        }),
      })
    );
  });

  it("guarantees active loads are queried separately from delivered history", async () => {
    const activeRow = { ...row, id: "active-1", status: "InTransit" };
    const deliveredRow = { ...row, id: "delivered-1", status: "Delivered" };

    const findMany = vi
      .fn()
      .mockResolvedValueOnce([activeRow])
      .mockResolvedValueOnce([deliveredRow]);
    withOrg.mockImplementation((_orgId, callback) => callback({ load: { findMany } }));

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.loads).toHaveLength(2);
    expect(body.loads[0].id).toBe("active-1");
    expect(body.loads[1].id).toBe("delivered-1");

    // First query: active loads (notIn Delivered, Cancelled)
    expect(findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          status: { notIn: ["Delivered", "Cancelled"] },
        }),
      })
    );

    // Second query: delivered / cancelled loads
    expect(findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["Delivered", "Cancelled"] },
        }),
      })
    );
  });
});
