import { beforeEach, describe, expect, it, vi } from "vitest";

const withOrg = vi.fn();
const vehicleFindMany = vi.fn();
const getDocumentUrl = vi.fn();

vi.mock("@/lib/with-org", () => ({ withOrg: (...args: unknown[]) => withOrg(...args) }));
vi.mock("@/lib/db", () => ({ default: {} }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/storage", () => ({
  isOrgNamespacedKey: (key: string | null | undefined, orgId: string, segment: string) =>
    key?.startsWith(`documents/${segment}/${orgId}/`) ?? false,
  getDocumentUrl: (...args: unknown[]) => getDocumentUrl(...args),
}));

import { readStatementForSettlement } from "./statement-read";

const ORG = "org_1";

type SettlementLineFixture = {
  id: string;
  kind: string;
  loadId: string | null;
  tripId?: string | null;
  planId: string | null;
  recurringDeductionId: string | null;
  label: string;
  amountCents: number;
  proposedAmountCents?: number;
  codPolicy?: string;
  policySource?: string;
  sourceType?: string;
  sourceSnapshot?: unknown;
  createdAt: Date;
};

type SettlementFixture = {
  id: string;
  orgId: string;
  driverId: string;
  status: string;
  statementNumber: number;
  payrollId: string;
  periodStart: Date;
  periodEnd: Date;
  lines: SettlementLineFixture[];
  codPolicySnapshot: { version: number; appliedLabel: string };
  driver: {
    name: string;
    address: string;
    type: string;
    truck: { unitNumber: string } | null;
    marginPercent: number;
    email: string;
  };
};

type LoadFixture = {
  id: string;
  loadNumber: string;
  origin: string;
  destination: string;
  pickupDate: Date | null;
  deliveryDate: Date | null;
  distanceMiles: number | null;
  paymentMethod: string;
};

type TripLoadDisplayFixture = {
  id: string;
  loadNumber: string;
  customerName: string;
};

type TripReadFixture = {
  id: string;
  stops: Array<{ purpose: string }>;
};

function settlement(status: string): SettlementFixture {
  return {
    id: "stmt_1",
    orgId: ORG,
    driverId: "driver_1",
    status,
    statementNumber: 4,
    payrollId: "2026-28",
    periodStart: new Date("2026-07-06T00:00:00.000Z"),
    periodEnd: new Date("2026-07-12T00:00:00.000Z"),
    lines: [
      {
        id: "line_1",
        kind: "load",
        loadId: "load_1",
        planId: null,
        recurringDeductionId: null,
        label: "Load 42 Austin→Dallas",
        amountCents: 90000,
        createdAt: new Date("2026-07-12T12:00:00.000Z"),
      },
      {
        id: "line_cod",
        kind: "cod-collected",
        loadId: "load_1",
        planId: null,
        recurringDeductionId: null,
        label: "COD collected · Load 42",
        amountCents: 30_000,
        proposedAmountCents: 30_000,
        codPolicy: "companyShare",
        policySource: "org",
        sourceType: "cod",
        sourceSnapshot: {
          version: 1,
          allocationStatus: "confirmed",
          orderId: "order_1",
          loadNumber: "FROZEN-42",
          deliveryDate: "2026-07-08T00:00:00.000Z",
          paymentMethod: "COD",
          allocatedGrossCents: 120_000,
          driverPayCents: 90_000,
          companyShareCents: 30_000,
          orgPolicyAtDraft: "companyShare",
          driverPolicyAtDraft: null,
        },
        createdAt: new Date("2026-07-12T12:00:00.000Z"),
      },
    ],
    codPolicySnapshot: {
      version: 1,
      appliedLabel: "Company share",
    },
    driver: {
      name: "Pat Driver",
      address: "1 Hauler Way",
      type: "Owner Operator",
      truck: { unitNumber: "T-9" },
      marginPercent: 10,
      email: "pat@example.com",
    },
  };
}

function installTx(status: string, settlementOverride?: SettlementFixture) {
  const tx = {
    settlement: {
      findFirst: vi.fn(async () => settlementOverride ?? settlement(status)),
      findMany: vi.fn(async (): Promise<SettlementFixture[]> => []),
    },
    organization: {
      findFirst: vi.fn(async () => ({
        name: "Acme Carriers",
        address: "9 Depot Ave",
        phone: "555-0100",
        usDot: "1234567",
        mcNumber: "7654321",
        logoKey: `documents/org-branding/${ORG}/2026/logo.png`,
      })),
    },
    load: {
      findMany: vi.fn(async (args?: unknown): Promise<Array<LoadFixture | TripLoadDisplayFixture>> => {
        void args;
        return [{
          id: "load_1",
          loadNumber: "42",
          origin: "Austin, TX",
          destination: "Dallas, TX",
          pickupDate: new Date("2026-07-06T00:00:00.000Z"),
          deliveryDate: new Date("2026-07-07T00:00:00.000Z"),
          distanceMiles: 195,
          paymentMethod: "COD",
        }];
      }),
    },
    vehicle: { findMany: (...args: unknown[]) => vehicleFindMany(...args) },
    recurringDeduction: { findMany: vi.fn(async () => []) },
    deductionPlan: { findMany: vi.fn(async () => []) },
    trip: { findMany: vi.fn(async (): Promise<TripReadFixture[]> => []) },
  };
  withOrg.mockImplementation((_orgId: string, callback: (client: typeof tx) => unknown) => callback(tx));
  return tx;
}

beforeEach(() => {
  withOrg.mockReset();
  vehicleFindMany.mockReset().mockResolvedValue([
    {
      assignedLoadId: "load_1",
      position: 1,
      vehicleInfo: "2023 Toyota Camry",
      rawVin: "4T1G11AK5PU000001",
      vehicleLotNumber: "LOT-42",
    },
  ]);
  getDocumentUrl.mockReset().mockResolvedValue("https://storage.example/logo.png?sig=read-only");
});

describe("readStatementForSettlement — P6 Vehicle history", () => {
  it("orders emailed/downloaded trips by frozen basis date, oldest first", async () => {
    const row = settlement("Finalized");
    row.lines = [
      {
        ...row.lines[0],
        id: "newer-line",
        loadId: "load_newer",
        sourceSnapshot: { version: 1, basisDate: "2026-07-10T00:00:00.000Z" },
      },
      {
        ...row.lines[0],
        id: "older-line",
        loadId: "load_older",
        sourceSnapshot: { version: 1, basisDate: "2026-07-07T00:00:00.000Z" },
      },
    ];
    const tx = installTx("Finalized", row);
    tx.load.findMany.mockResolvedValue([
      {
        id: "load_newer", loadNumber: "NEW", origin: "B", destination: "C",
        pickupDate: new Date("2026-07-10T00:00:00.000Z"), deliveryDate: null,
        distanceMiles: null, paymentMethod: "BILL",
      },
      {
        id: "load_older", loadNumber: "OLD", origin: "A", destination: "B",
        pickupDate: new Date("2026-07-07T00:00:00.000Z"), deliveryDate: null,
        distanceMiles: null, paymentMethod: "BILL",
      },
    ]);
    vehicleFindMany.mockResolvedValue([]);

    const result = await readStatementForSettlement(ORG, "stmt_1");

    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.vm.trips.map((trip) => trip.loadNumber)).toEqual(["OLD", "NEW"]);
  });

  it("Finalized keeps assigned Vehicle rows even when they are now voided", async () => {
    installTx("Finalized");

    const result = await readStatementForSettlement(ORG, "stmt_1");

    expect(result.status).toBe("ok");
    expect(vehicleFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        orgId: ORG,
        assignedLoadId: { in: ["load_1"] },
      },
    }));
    if (result.status !== "ok") return;
    expect(result.vm.meta.totalVehicles).toBe(1);
    expect(result.vm.trips[0].vehicles[0].identityLabel).toBe(
      "2023 Toyota Camry · VIN 4T1G11AK5PU000001 · Lot LOT-42"
    );
  });

  it("Draft reads only active assigned Vehicles", async () => {
    installTx("Draft");

    await readStatementForSettlement(ORG, "stmt_1");

    expect(vehicleFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        orgId: ORG,
        assignedLoadId: { in: ["load_1"] },
        voidedAt: null,
      },
    }));
  });

  it("uses Phase-7 branding without exposing the private logoKey", async () => {
    installTx("Paid");

    const result = await readStatementForSettlement(ORG, "stmt_1");

    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.vm.header.company).toEqual({
      name: "Acme Carriers",
      address: "9 Depot Ave",
      phone: "555-0100",
      usDot: "1234567",
      mcNumber: "7654321",
      logoUrl: "https://storage.example/logo.png?sig=read-only",
    });
    expect(JSON.stringify(result.vm)).not.toContain("documents/org-branding/");
  });

  it("projects COD lines and the finalized policy snapshot through the shared VM", async () => {
    installTx("Finalized");
    const result = await readStatementForSettlement(ORG, "stmt_1");
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.vm.codPolicyLabel).toBe("Company share");
    expect(result.vm.codCollected[0]).toMatchObject({
      loadId: "load_1",
      loadNumber: "FROZEN-42",
      deliveryDate: "2026-07-08T00:00:00.000Z",
      paymentMethod: "COD",
      amountCents: 30_000,
      policy: "companyShare",
    });
    expect(result.vm.moneySummary.codCollectedCents).toBe(30_000);
    expect(result.vm.moneySummary.payoutCents).toBe(60_000);
  });

  it("renders real Trip rows and uses frozen Trip gross in current and YTD totals", async () => {
    const row = settlement("Finalized");
    row.lines = [{
      id: "line_trip",
      kind: "trip",
      loadId: null,
      tripId: "trip_1",
      planId: null,
      recurringDeductionId: null,
      label: "Trip T-2041",
      amountCents: 70_175,
      sourceType: "trip-pay",
      sourceSnapshot: {
        version: 1,
        tripCompensationId: "comp_1",
        tripNumber: "T-2041",
        completedAt: "2026-07-10T18:00:00.000Z",
        grossBasisCents: 250_625,
        driverPayCents: 70_175,
        contributionCents: 180_450,
        loads: [
          { loadId: "load_1", allocatedGrossCentsAtConfirm: 120_000 },
          { loadId: "load_2", allocatedGrossCentsAtConfirm: 130_625 },
        ],
        calculationSnapshot: {
          context: { vehicleCount: 8 },
          calculation: {
            grossBasisCents: 250_625,
            driverPayCents: 70_175,
            contributionCents: 180_450,
            components: [{ kind: "percentGross", amountCents: 70_175, percentBps: 2_800 }],
          },
        },
      },
      createdAt: new Date("2026-07-12T12:00:00.000Z"),
    }];
    const tx = installTx("Finalized", row);
    tx.settlement.findMany.mockResolvedValue([row]);
    tx.trip.findMany.mockResolvedValue([{
      id: "trip_1",
      stops: [
        { purpose: "Pickup" },
        { purpose: "Pickup" },
        { purpose: "Delivery" },
      ],
    }]);
    tx.load.findMany.mockImplementation(async (input?: unknown) => {
      const args = input as { where?: { id?: { in?: string[] } } } | undefined;
      const ids = args?.where?.id?.in ?? [];
      if (ids.includes("load_2")) {
        return [
          { id: "load_1", loadNumber: "L-1001", customerName: "ACV" },
          { id: "load_2", loadNumber: "L-1002", customerName: "Manheim" },
        ];
      }
      return [];
    });
    vehicleFindMany.mockResolvedValue([]);

    const result = await readStatementForSettlement(ORG, "stmt_1");

    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.vm.meta.totalTrips).toBe(1);
    expect(result.vm.moneySummary.loadGrossCents).toBe(250_625);
    expect(result.vm.header.ytd.grossCents).toBe(250_625);
    expect(result.vm.tripRows[0]).toMatchObject({
      tripNumber: "T-2041",
      grossCents: 250_625,
      driverEarningCents: 70_175,
      payBasisLabel: "28% of Trip gross",
      pickupCount: 2,
      deliveryCount: 1,
      brokerCount: 2,
    });
    expect(result.vm.tripRows[0].loads.map((load) => load.loadNumber)).toEqual([
      "L-1001",
      "L-1002",
    ]);
  });
});
