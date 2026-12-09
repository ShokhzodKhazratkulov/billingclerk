import { beforeEach, describe, expect, it, vi } from "vitest";

const session = { orgId: "org_1", role: "admin", email: "a@example.com", userId: "u_1" };
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
const logActionCriticalMock = vi.hoisted(() => vi.fn(async (...args: unknown[]) => {
  void args;
}));
vi.mock("@/lib/audit-critical", () => ({
  logActionCritical: (...args: unknown[]) => logActionCriticalMock(...args),
}));
vi.mock("@/lib/advisory-lock", () => ({ takeAdvisoryXactLock: vi.fn(async () => {}) }));

let currentTx: ReturnType<typeof txFixture>;
const withOrgMock = vi.fn(async (_orgId: string, fn: (tx: ReturnType<typeof txFixture>) => unknown) => fn(currentTx));
vi.mock("@/lib/with-org", () => ({ withOrg: (...args: unknown[]) => withOrgMock(...args as [string, (tx: ReturnType<typeof txFixture>) => unknown]) }));

import { NextRequest } from "next/server";
import { driverAuditSelect } from "@/lib/driver-audit";
import { DELETE, POST, PUT } from "./route";

function txFixture(options: { truckStatus?: string; trailerStatus?: string } = {}) {
  let driverState = {
    id: "driver_1",
    orgId: "org_1",
    name: "Driver One",
    phone: "555-0100",
    email: "driver@example.com",
    licenseNumber: "DL-1",
    truckId: "truck_old" as string | null,
    truckNumber: "100" as string | null,
    trailerId: "trailer_old" as string | null,
    trailerType: "Open" as string | null,
    unitCount: 7 as number | null,
    type: "Company Driver",
    marginPercent: 30,
    weeklyCarCapacity: 10 as number | null,
    status: "Active",
    address: "1 Main St" as string | null,
    notes: "Original note" as string | null,
    operableOnly: false,
    hireDate: new Date("2026-03-04T00:00:00.000Z") as Date | null,
  };
  const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
    id: "driver_new",
    ...data,
    truck: data.truckId ? { id: data.truckId, unitNumber: "101" } : null,
    trailer: data.trailerId ? { id: data.trailerId, unitNumber: "T-9" } : null,
  }));
  const updateMany = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    driverState = { ...driverState, ...data };
    return { count: 1 };
  });
  const findFirst = vi.fn(async (query: { select?: Record<string, unknown> }) => {
    if (query.select) return { ...driverState };
    return {
      ...driverState,
      truck: null,
      trailer: null,
    };
  });
  const deleteMany = vi.fn(async () => ({ count: 1 }));
  return {
    $queryRaw: vi.fn(async () => [{
      id: driverState.id,
      truckId: driverState.truckId,
      trailerId: driverState.trailerId,
    }]),
    driver: { create, updateMany, findFirst, findMany: vi.fn(async () => []), deleteMany },
    truck: {
      findFirst: vi.fn(async () => ({
        id: "truck_1",
        unitNumber: "101",
        status: options.truckStatus ?? "Active",
      })),
    },
    trailer: {
      findFirst: vi.fn(async () => ({
        id: "trailer_1",
        unitNumber: "T-9",
        trailerType: "CarHauler",
        nominalVehicleCapacity: 9,
        enclosed: false,
        status: options.trailerStatus ?? "Active",
      })),
    },
    _create: create,
    _updateMany: updateMany,
    _deleteMany: deleteMany,
  };
}

function request(method: "POST" | "PUT", body: unknown) {
  return new NextRequest("http://x/api/drivers", { method, body: JSON.stringify(body) });
}

const deleteRequest = () => new NextRequest("http://x/api/drivers?id=driver_1", {
  method: "DELETE",
});

function auditCall() {
  return logActionCriticalMock.mock.calls[0] as [
    unknown,
    {
      action: string;
      changes: {
        before: Record<string, unknown> | null;
        after: Record<string, unknown> | null;
      };
    },
    unknown,
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  currentTx = txFixture();
});

describe("driver profile equipment", () => {
  it("persists linked assets and derives legacy mirrors on create", async () => {
    const response = await POST(request("POST", {
      name: "Driver One",
      truckId: "truck_1",
      trailerId: "trailer_1",
    }));
    expect(response.status).toBe(200);
    expect(currentTx._create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        truckId: "truck_1",
        truckNumber: "101",
        trailerId: "trailer_1",
        trailerType: "Open",
        unitCount: 9,
      }),
    }));
    const audit = auditCall();
    expect(audit[1]).toMatchObject({
      action: "driver.create",
      changes: {
        before: null,
        after: {
          name: "Driver One",
          truckId: "truck_1",
          truckNumber: "101",
          trailerId: "trailer_1",
          trailerType: "Open",
          unitCount: 9,
        },
      },
    });
    expect(Object.keys(audit[1].changes.after!).sort())
      .toEqual(Object.keys(driverAuditSelect).sort());
    expect(audit[2]).toBe(currentTx);
  });

  it("rejects out-of-service equipment before creating a driver", async () => {
    currentTx = txFixture({ truckStatus: "OutOfService" });
    const response = await POST(request("POST", { name: "Driver One", truckId: "truck_1" }));
    expect(response.status).toBe(409);
    expect(currentTx._create).not.toHaveBeenCalled();
  });

  it("rejects legacy free-text equipment before opening a transaction", async () => {
    const response = await PUT(request("PUT", { id: "driver_1", truckNumber: "999" }));
    expect(response.status).toBe(400);
    expect(withOrgMock).not.toHaveBeenCalled();
  });

  it("clears linked equipment and its compatibility mirrors together", async () => {
    const response = await PUT(request("PUT", {
      id: "driver_1",
      truckId: null,
      trailerId: null,
    }));
    expect(response.status).toBe(200);
    expect(currentTx._updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        truckId: null,
        truckNumber: null,
        trailerId: null,
        trailerType: null,
        unitCount: null,
      }),
    }));
  });

  it("audits a non-equipment edit with complete typed before/after snapshots", async () => {
    const response = await PUT(request("PUT", {
      id: "driver_1",
      phone: "555-0199",
      notes: "Updated by dispatch",
    }));

    expect(response.status).toBe(200);
    const audit = auditCall();
    expect(audit[1]).toMatchObject({
      action: "driver.update",
      changes: {
        before: { phone: "555-0100", notes: "Original note", truckId: "truck_old" },
        after: { phone: "555-0199", notes: "Updated by dispatch", truckId: "truck_old" },
      },
    });
    expect(Object.keys(audit[1].changes.before!).sort())
      .toEqual(Object.keys(driverAuditSelect).sort());
    expect(Object.keys(audit[1].changes.after!).sort())
      .toEqual(Object.keys(driverAuditSelect).sort());
    expect(audit[2]).toBe(currentTx);
  });

  it("audits delete with the complete pre-delete snapshot", async () => {
    const response = await DELETE(deleteRequest());

    expect(response.status).toBe(200);
    expect(currentTx._deleteMany).toHaveBeenCalledWith({
      where: { id: "driver_1", orgId: "org_1" },
    });
    const audit = auditCall();
    expect(audit[1]).toMatchObject({
      action: "driver.delete",
      changes: {
        before: { name: "Driver One", phone: "555-0100", truckId: "truck_old" },
        after: null,
      },
    });
    expect(Object.keys(audit[1].changes.before!).sort())
      .toEqual(Object.keys(driverAuditSelect).sort());
    expect(audit[2]).toBe(currentTx);
  });

  it.each([
    ["SQLSTATE 23001", { code: "23001" }],
    [
      "a code-less adapter wrapper",
      new Error(
        'update or delete on table "Driver" violates RESTRICT setting of foreign key constraint "Accident_orgId_driverId_fkey"'
      ),
    ],
  ])("returns the full retained-history conflict for PostgreSQL 18 RESTRICT via %s", async (_shape, error) => {
    withOrgMock.mockRejectedValueOnce(error);

    const response = await DELETE(deleteRequest());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error:
        "This driver has load, settlement, compliance-document, claim, roadside-inspection or accident history and can't be deleted. Set them Inactive instead.",
    });
  });

  it.each([
    ["create", () => POST(request("POST", { name: "Driver Two" })), "_create"],
    ["update", () => PUT(request("PUT", { id: "driver_1", phone: "555-0199" })), "_updateMany"],
    ["delete", () => DELETE(deleteRequest()), "_deleteMany"],
  ] as const)("rolls back %s when its critical audit receipt fails", async (_name, mutate, writer) => {
    let committed = false;
    withOrgMock.mockImplementationOnce(async (_orgId, run) => {
      const value = await run(currentTx);
      committed = true;
      return value;
    });
    logActionCriticalMock.mockRejectedValueOnce(new Error("audit unavailable"));

    const response = await mutate();

    expect(response.status).toBe(500);
    expect(currentTx[writer]).toHaveBeenCalled();
    expect(committed).toBe(false);
  });

  it("returns a conflict when an asset is already linked to another active driver", async () => {
    currentTx._updateMany.mockRejectedValueOnce({ code: "23505" });
    const response = await PUT(request("PUT", {
      id: "driver_1",
      truckId: "truck_1",
    }));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "That truck or trailer is already linked to another active driver.",
    });
  });
});

// R-6 mitigation (spec §14): licenseExpiration is z.never() on both schemas
// now (F-2) — nothing in tsc/lint/vitest would otherwise catch a stale caller
// still sending the field, and it becomes a runtime 400 on every save once
// the wire schema refuses it. Asserted here, through the REAL route, so a
// future re-add of the field to either schema fails this test immediately.
describe("licenseExpiration retirement (F-2)", () => {
  it("POST carrying licenseExpiration is refused with 400, before opening a transaction", async () => {
    const response = await POST(request("POST", {
      name: "New Driver",
      licenseExpiration: "2027-01-01",
    }));
    expect(response.status).toBe(400);
    expect(currentTx._create).not.toHaveBeenCalled();
  });

  it("PUT carrying licenseExpiration is refused with 400, before opening a transaction", async () => {
    const response = await PUT(request("PUT", {
      id: "driver_1",
      licenseExpiration: "2027-01-01",
    }));
    expect(response.status).toBe(400);
    expect(currentTx._updateMany).not.toHaveBeenCalled();
  });
});
