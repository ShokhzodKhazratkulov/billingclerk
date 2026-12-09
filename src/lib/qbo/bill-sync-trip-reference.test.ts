import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ default: {} }));

const qboFetch = vi.fn();
vi.mock("@/lib/qbo/client", () => ({
  qboFetch: (...args: unknown[]) => qboFetch(...args),
  isQboConfigured: () => true,
}));

vi.mock("@/lib/org-config", () => ({
  getOrgConfig: vi.fn(async () => "ACC-1"),
  setOrgConfig: vi.fn(),
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/qbo/class-sync", () => ({ ensureDriverClass: vi.fn(async () => null) }));
vi.mock("@/lib/qbo/sync-health", () => ({ recordPushFailure: vi.fn(async () => 1) }));

const settlementFindFirst = vi.fn();
const settlementUpdateMany = vi.fn(async (...args: unknown[]) => {
  void args;
  return { count: 1 };
});
const settlementUpdate = vi.fn(async (...args: unknown[]) => {
  void args;
  return {};
});
const driverFindFirst = vi.fn(async (...args: unknown[]) => {
  void args;
  return {
    id: "driver-1",
    name: "Driver",
    email: null,
    phone: null,
    qboVendorId: "V-1",
  };
});
const auditCreate = vi.fn(async (...args: unknown[]) => {
  void args;
  return {};
});

vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, callback: (tx: unknown) => unknown) => callback({
    settlement: {
      findFirst: (...args: unknown[]) => settlementFindFirst(...args),
      updateMany: (...args: unknown[]) => settlementUpdateMany(...args),
      update: (...args: unknown[]) => settlementUpdate(...args),
    },
    driver: { findFirst: (...args: unknown[]) => driverFindFirst(...args) },
    auditLog: { create: (...args: unknown[]) => auditCreate(...args) },
  }),
}));

import {
  mapSettlementToBill,
  pushSettlementBillToQbo,
  type BillLine,
  type BillSettlement,
} from "./bill-sync";

const periodStart = new Date("2026-06-22T00:00:00.000Z");
const periodEnd = new Date("2026-06-28T23:59:59.999Z");

function tripSourceSnapshot() {
  return {
    version: 1,
    tripCompensationId: "comp-1",
    tripNumber: "T-2041",
    completedAt: "2026-06-27T18:00:00.000Z",
    grossBasisCents: 250_625,
    driverPayCents: 70_175,
    contributionCents: 180_450,
    calculationSnapshot: {},
    loads: [
      { loadId: "load-1", allocatedGrossCentsAtConfirm: 125_000 },
      { loadId: "load-2", allocatedGrossCentsAtConfirm: 125_625 },
    ],
  };
}

describe("QBO Trip earning references", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settlementUpdateMany.mockResolvedValue({ count: 1 });
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: {} })
      .mockResolvedValueOnce({ Bill: { Id: "BILL-TRIP" } });
  });

  it("keeps mixed earning kinds on one positive line with source references", () => {
    const settlement: BillSettlement = {
      id: "settlement-1",
      driverId: "driver-1",
      status: "Finalized",
      statementNumber: 3,
      payrollId: "2026-26",
      periodStart,
      periodEnd,
      ledgerVersion: null,
    };
    const lines: BillLine[] = [
      { kind: "load", label: "Load L-42", amountCents: 100_000, reference: "Load L-42" },
      {
        kind: "trip",
        label: "Trip T-2041",
        amountCents: 240_800,
        reference: "Trip T-2041 [trip-1] · Loads L-1001, L-1002",
      },
    ];

    const bill = mapSettlementToBill(settlement, lines, "V-1", "ACC-1");
    const mapped = bill.Line as Array<{ Amount: number; Description: string }>;
    expect(mapped).toHaveLength(1);
    expect(mapped[0].Amount).toBe(3_408);
    expect(mapped[0].Description).toContain("Trip T-2041 [trip-1]");
    expect(bill.PrivateNote).toContain("Loads L-1001, L-1002");
  });

  it("uses frozen membership and user-facing Load numbers in the pushed Bill", async () => {
    settlementFindFirst.mockResolvedValue({
      id: "settlement-1",
      driverId: "driver-1",
      status: "Finalized",
      statementNumber: 3,
      payrollId: "2026-26",
      periodStart,
      periodEnd,
      qboBillId: null,
      qboStatus: null,
      ledgerVersion: null,
      openingBalanceCents: 0,
      payoutCents: 0,
      lines: [{
        kind: "trip",
        tripId: "trip-1",
        label: "Trip T-2041",
        amountCents: 70_175,
        waivedAt: null,
        recurringDeduction: null,
        sourceSnapshot: tripSourceSnapshot(),
        trip: {
          tripNumber: "T-2041",
          tripLoads: [
            { loadId: "load-1", load: { loadNumber: "L-1001" } },
            { loadId: "load-2", load: { loadNumber: "L-1002" } },
          ],
        },
      }],
    });

    await expect(pushSettlementBillToQbo("org-1", "settlement-1")).resolves.toMatchObject({
      ok: true,
      qboBillId: "BILL-TRIP",
    });
    const billCall = qboFetch.mock.calls.find((call) => String(call[1]).startsWith("/bill?"))!;
    const body = JSON.parse((billCall[2] as { body: string }).body);
    expect(body.Line).toHaveLength(1);
    expect(body.Line[0].Description).toContain("Trip T-2041 [trip-1]");
    expect(body.PrivateNote).toContain("Loads L-1001, L-1002");
  });
});
