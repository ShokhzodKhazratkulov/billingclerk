import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const session = { orgId: "org1", role: "admin", email: "admin@tenant.com", userId: "u1" };
const logActionCritical = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("@/lib/db", () => ({ default: {} }));
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/settlement-assembly", () => ({
  assembleConfiguredAndProposalLines: vi.fn(async () => ({ lines: [], orgPolicy: "off" })),
  SettlementProposalError: class SettlementProposalError extends Error {},
}));

let currentTx: unknown;
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => unknown) => fn(currentTx)),
}));

import { createSettlement, getSettlements } from "./read-create";
import { assembleConfiguredAndProposalLines } from "@/lib/settlement-assembly";

const mockAssemble = assembleConfiguredAndProposalLines as unknown as ReturnType<typeof vi.fn>;

function post(body: unknown) {
  return new NextRequest("http://x/api/settlements", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

function get(url = "http://x/api/settlements") {
  return new NextRequest(url);
}

function deliveredLoad(overrides: {
  id: string;
  pickupDate: Date | null;
  deliveryDate: Date | null;
  createdAt: Date;
  driverPay: number;
}) {
  return {
    id: overrides.id,
    loadNumber: overrides.id,
    origin: "LA",
    destination: "PHX",
    pickupDate: overrides.pickupDate,
    deliveryDate: overrides.deliveryDate,
    createdAt: overrides.createdAt,
    financials: { driverPay: overrides.driverPay },
    compensation: null,
  };
}

function txFor(
  basis: "deliveryDate" | "pickupDate",
  loads: ReturnType<typeof deliveredLoad>[],
  tripRows: unknown[] = []
) {
  const settlementFindFirst = vi.fn(async (args: unknown): Promise<unknown> => {
    void args;
    return null;
  });
  const settlementCreate = vi.fn(async (args: {
    data: {
      driverId: string;
      periodStart: Date;
      periodEnd: Date;
      status: string;
      eligibilityBasis: string;
      lines: { create: Array<{ kind: string; amountCents: number }> };
    };
  }) => ({
    id: "stmt1",
    orgId: "org1",
    driverId: args.data.driverId,
    periodStart: args.data.periodStart,
    periodEnd: args.data.periodEnd,
    status: args.data.status,
    eligibilityBasis: args.data.eligibilityBasis,
    ledgerVersion: null,
    payoutCents: 0,
    driver: { name: "Pat" },
    lines: args.data.lines.create.map((line, index) => ({ id: `line-${index}`, ...line })),
  }));
  return {
    $queryRaw: vi.fn(async () => [{ id: "locked" }]),
    $executeRaw: vi.fn(async () => 0),
    orgConfig: {
      findUnique: vi.fn(async () => ({ value: basis })),
      findMany: vi.fn(async () => tripRows.length > 0 ? [
        { key: "trips.enabled", value: "true" },
        { key: "trips.driverPayEnabled", value: "true" },
      ] : []),
    },
    driver: {
      findFirst: vi.fn(async () => ({ id: "driver1", name: "Pat", codSettlementPolicy: null })),
    },
    load: {
      findMany: vi.fn(async (args: { where: { AND: Array<{ OR: unknown }> } }) => {
        void args;
        return loads;
      }),
    },
    trip: {
      findMany: vi.fn(async () => tripRows),
    },
    settlement: {
      findFirst: settlementFindFirst,
      create: settlementCreate,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAssemble.mockResolvedValue({ lines: [], orgPolicy: "off" });
});

async function previewDigestFor(
  tx: ReturnType<typeof txFor>,
  periodStart = "2026-08-01",
  periodEnd = "2026-08-07"
) {
  currentTx = tx;
  const response = await createSettlement(post({
    driverId: "driver1",
    periodStart,
    periodEnd,
    preview: true,
  }));
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.previewDigest).toMatch(/^v1:[a-f0-9]{64}$/);
  return body.previewDigest as string;
}

describe("POST /api/settlements create/preview eligibility basis", () => {
  it("previews pickup-basis loads with chronological snapshots and fallback counts", async () => {
    const tx = txFor("pickupDate", [
      deliveredLoad({
        id: "pickup-direct",
        pickupDate: new Date("2026-08-03T00:00:00Z"),
        deliveryDate: new Date("2026-08-10T00:00:00Z"),
        createdAt: new Date("2026-08-01T00:00:00Z"),
        driverPay: 10_000,
      }),
      deliveredLoad({
        id: "delivery-fallback",
        pickupDate: null,
        deliveryDate: new Date("2026-08-02T00:00:00Z"),
        createdAt: new Date("2026-08-01T00:00:00Z"),
        driverPay: 20_000,
      }),
    ]);
    currentTx = tx;

    const response = await createSettlement(post({
      driverId: "driver1",
      periodStart: "2026-08-01",
      periodEnd: "2026-08-07",
      preview: true,
    }));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      eligibilityBasis: "pickupDate",
      loadCount: 2,
      fallbackCount: 1,
      grossPayCents: 30_000,
    });
    expect(body.lines.map((line: { loadId: string }) => line.loadId)).toEqual([
      "delivery-fallback",
      "pickup-direct",
    ]);
    expect(body.lines[0].sourceSnapshot).toMatchObject({
      eligibilityBasis: "pickupDate",
      basisSource: "deliveryDate",
      basisDate: "2026-08-02T00:00:00.000Z",
    });
    const loadQuery = tx.load.findMany.mock.calls[0]?.[0];
    expect(loadQuery?.where.AND[1]?.OR).toEqual([
      {
        pickupDate: {
          gte: new Date("2026-08-01T00:00:00.000Z"),
          lte: new Date("2026-08-08T03:59:59.999Z"),
        },
      },
      {
        pickupDate: null,
        deliveryDate: {
          gte: new Date("2026-08-01T00:00:00.000Z"),
          lte: new Date("2026-08-08T03:59:59.999Z"),
        },
      },
      {
        pickupDate: null,
        deliveryDate: null,
        createdAt: {
          gte: new Date("2026-08-01T04:00:00.000Z"),
          lte: new Date("2026-08-08T03:59:59.999Z"),
        },
      },
    ]);
  });

  it("assembles Trip earnings and sends the direct-plus-child union to deductions", async () => {
    const direct = deliveredLoad({
      id: "direct-load",
      pickupDate: new Date("2026-08-03T00:00:00Z"),
      deliveryDate: new Date("2026-08-04T00:00:00Z"),
      createdAt: new Date("2026-08-01T00:00:00Z"),
      driverPay: 10_000,
    });
    const tripRows = [{
      id: "trip-1",
      tripNumber: "T-2041",
      status: "Completed",
      driverId: "driver1",
      completedAt: new Date("2026-08-05T12:00:00Z"),
      settledOnSettlementId: null,
      tripLoads: [{ loadId: "trip-load" }],
      compensations: [{
        id: "trip-comp-1",
        status: "Confirmed",
        grossBasisCents: 50_000,
        driverPayCents: 15_000,
        contributionCents: 35_000,
        calculationSnapshot: { version: 1, basis: "PercentGross" },
        loads: [{ loadId: "trip-load", allocatedGrossCentsAtConfirm: 50_000 }],
      }],
    }];
    const tx = txFor("deliveryDate", [direct], tripRows);
    currentTx = tx;

    const response = await createSettlement(post({
      driverId: "driver1",
      periodStart: "2026-08-01",
      periodEnd: "2026-08-07",
      preview: true,
    }));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      loadCount: 2,
      directLoadCount: 1,
      tripCount: 1,
      grossPayCents: 25_000,
      tripsAwaitingCompensation: [],
      lines: expect.arrayContaining([
        expect.objectContaining({ kind: "trip", tripId: "trip-1", amountCents: 15_000 }),
      ]),
    });
    expect(tx.load.findMany.mock.calls[0]?.[0]).toMatchObject({
      where: { tripLoads: { none: { removedAt: null } } },
    });
    expect(mockAssemble).toHaveBeenCalledWith(expect.objectContaining({
      loadIds: ["direct-load", "trip-load"],
    }));

    const saved = await createSettlement(post({
      driverId: "driver1",
      periodStart: "2026-08-01",
      periodEnd: "2026-08-07",
      preview: false,
      expectedEligibilityBasis: "deliveryDate",
      expectedPreviewDigest: body.previewDigest,
    }));
    expect(saved.status).toBe(200);
    const createCall = tx.settlement.create.mock.calls[0]?.[0] as unknown as {
      data: { lines: { create: Array<{ kind: string; tripId: string | null }> } };
    };
    expect(createCall.data.lines.create).toContainEqual(
      expect.objectContaining({ kind: "trip", tripId: "trip-1" })
    );
  });

  it("rejects create when the saved preview basis no longer matches current settings", async () => {
    const tx = txFor("pickupDate", []);
    currentTx = tx;

    const response = await createSettlement(post({
      driverId: "driver1",
      periodStart: "2026-08-01",
      periodEnd: "2026-08-07",
      preview: false,
      expectedEligibilityBasis: "deliveryDate",
    }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      eligibilityBasis: "pickupDate",
      expectedEligibilityBasis: "deliveryDate",
    });
    expect(tx.load.findMany).not.toHaveBeenCalled();
    expect(tx.settlement.create).not.toHaveBeenCalled();
  });

  it("allows preparing a later Draft; chronological order is enforced at finalize", async () => {
    const tx = txFor("deliveryDate", []);
    tx.settlement.findFirst.mockImplementation(async (args: unknown) => {
      const where = (args as { where?: { status?: unknown } }).where;
      if (where?.status === "Draft") throw new Error("creation must not scan earlier Drafts");
      return null;
    });
    const digest = await previewDigestFor(tx, "2026-07-27", "2026-08-02");

    const response = await createSettlement(post({
      driverId: "driver1",
      periodStart: "2026-07-27",
      periodEnd: "2026-08-02",
      preview: false,
      expectedEligibilityBasis: "deliveryDate",
      expectedPreviewDigest: digest,
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      id: "stmt1",
      eligibilityBasis: "deliveryDate",
    });
    expect(tx.load.findMany).toHaveBeenCalled();
    expect(tx.settlement.create).toHaveBeenCalledTimes(1);
  });

  it("does not return a successful create when its in-transaction audit receipt fails", async () => {
    const tx = txFor("deliveryDate", []);
    const digest = await previewDigestFor(tx);
    currentTx = tx;
    logActionCritical.mockRejectedValueOnce(new Error("audit unavailable"));

    const response = await createSettlement(post({
      driverId: "driver1",
      periodStart: "2026-08-01",
      periodEnd: "2026-08-07",
      preview: false,
      expectedEligibilityBasis: "deliveryDate",
      expectedPreviewDigest: digest,
    }));

    expect(response.status).toBe(500);
    expect(tx.settlement.create).toHaveBeenCalledTimes(1);
    expect(logActionCritical).toHaveBeenCalledWith(
      session,
      expect.objectContaining({ action: "settlement.create", entityId: "stmt1" }),
      tx
    );
  });

  it.each([
    ["a load is added", [deliveredLoad({ id: "load1", pickupDate: null, deliveryDate: new Date("2026-08-01T00:00:00Z"), createdAt: new Date("2026-08-01T00:00:00Z"), driverPay: 10_000 })], [
      deliveredLoad({ id: "load1", pickupDate: null, deliveryDate: new Date("2026-08-01T00:00:00Z"), createdAt: new Date("2026-08-01T00:00:00Z"), driverPay: 10_000 }),
      deliveredLoad({ id: "load2", pickupDate: null, deliveryDate: new Date("2026-08-02T00:00:00Z"), createdAt: new Date("2026-08-02T00:00:00Z"), driverPay: 20_000 }),
    ]],
    ["a load is removed", [
      deliveredLoad({ id: "load1", pickupDate: null, deliveryDate: new Date("2026-08-01T00:00:00Z"), createdAt: new Date("2026-08-01T00:00:00Z"), driverPay: 10_000 }),
      deliveredLoad({ id: "load2", pickupDate: null, deliveryDate: new Date("2026-08-02T00:00:00Z"), createdAt: new Date("2026-08-02T00:00:00Z"), driverPay: 20_000 }),
    ], [deliveredLoad({ id: "load1", pickupDate: null, deliveryDate: new Date("2026-08-01T00:00:00Z"), createdAt: new Date("2026-08-01T00:00:00Z"), driverPay: 10_000 })]],
    ["driver pay is repriced", [deliveredLoad({ id: "load1", pickupDate: null, deliveryDate: new Date("2026-08-01T00:00:00Z"), createdAt: new Date("2026-08-01T00:00:00Z"), driverPay: 10_000 })], [
      deliveredLoad({ id: "load1", pickupDate: null, deliveryDate: new Date("2026-08-01T00:00:00Z"), createdAt: new Date("2026-08-01T00:00:00Z"), driverPay: 10_001 }),
    ]],
  ])("rejects stale save when %s after preview", async (_label, previewLoads, saveLoads) => {
    const digest = await previewDigestFor(txFor("deliveryDate", previewLoads));
    const tx = txFor("deliveryDate", saveLoads);
    currentTx = tx;

    const response = await createSettlement(post({
      driverId: "driver1",
      periodStart: "2026-08-01",
      periodEnd: "2026-08-07",
      preview: false,
      expectedEligibilityBasis: "deliveryDate",
      expectedPreviewDigest: digest,
    }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: "stale_settlement_preview" });
    expect(tx.settlement.create).not.toHaveBeenCalled();
  });

  it.each([
    ["COD policy", { kind: "cod-collected", loadId: "load1", label: "COD", amountCents: 0, planId: null, recurringDeductionId: null, sourceType: "cod", proposedAmountCents: 0, codPolicy: "off", policySource: "org", overrideReason: null, sourceSnapshot: { version: 1, orgPolicyAtDraft: "off" } }, { kind: "cod-collected", loadId: "load1", label: "COD", amountCents: 10_000, planId: null, recurringDeductionId: null, sourceType: "cod", proposedAmountCents: 10_000, codPolicy: "full", policySource: "org", overrideReason: null, sourceSnapshot: { version: 1, orgPolicyAtDraft: "full" } }],
    ["deduction plan", { kind: "deduction", loadId: null, label: "Plan", amountCents: 5_000, planId: "plan1", recurringDeductionId: null, sourceType: "plan", proposedAmountCents: 5_000, codPolicy: null, policySource: null, overrideReason: null, sourceSnapshot: { version: 1, appliedBeforeCents: 0 } }, { kind: "deduction", loadId: null, label: "Plan", amountCents: 4_000, planId: "plan1", recurringDeductionId: null, sourceType: "plan", proposedAmountCents: 4_000, codPolicy: null, policySource: null, overrideReason: null, sourceSnapshot: { version: 1, appliedBeforeCents: 1_000 } }],
  ])("rejects stale save when %s config changes after preview", async (_label, beforeLine, afterLine) => {
    const load = deliveredLoad({ id: "load1", pickupDate: null, deliveryDate: new Date("2026-08-01T00:00:00Z"), createdAt: new Date("2026-08-01T00:00:00Z"), driverPay: 10_000 });
    mockAssemble
      .mockResolvedValueOnce({ lines: [beforeLine], orgPolicy: "off" })
      .mockResolvedValueOnce({ lines: [afterLine], orgPolicy: "off" });
    const digest = await previewDigestFor(txFor("deliveryDate", [load]));
    const tx = txFor("deliveryDate", [load]);
    currentTx = tx;

    const response = await createSettlement(post({
      driverId: "driver1",
      periodStart: "2026-08-01",
      periodEnd: "2026-08-07",
      preview: false,
      expectedEligibilityBasis: "deliveryDate",
      expectedPreviewDigest: digest,
    }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: "stale_settlement_preview" });
    expect(tx.settlement.create).not.toHaveBeenCalled();
  });
});

describe("GET /api/settlements persisted line ordering", () => {
  it("returns shuffled DB rows as load earnings oldest-to-newest, then non-load lines", async () => {
    currentTx = {
      settlement: {
        findFirst: vi.fn(async () => ({
          id: "stmt1",
          orgId: "org1",
          driverId: "driver1",
          periodStart: new Date("2026-08-01T00:00:00Z"),
          periodEnd: new Date("2026-08-07T23:59:59.999Z"),
          status: "Draft",
          ledgerVersion: null,
          payoutCents: 0,
          driver: { name: "Pat" },
          lines: [
            { id: "manual", kind: "deduction", loadId: null, label: "Manual", amountCents: 100, sourceType: "manual", sourceSnapshot: null },
            { id: "newer", kind: "load", loadId: "load-b", label: "Newer", amountCents: 200, sourceType: "load-pay", sourceSnapshot: { version: 1, basisDate: "2026-08-05T00:00:00.000Z" } },
            { id: "plan", kind: "deduction", loadId: null, label: "Plan", amountCents: 300, sourceType: "plan", sourceSnapshot: { version: 1 } },
            { id: "older", kind: "load", loadId: "load-a", label: "Older", amountCents: 400, sourceType: "load-pay", sourceSnapshot: { version: 1, basisDate: "2026-08-02T00:00:00.000Z" } },
            { id: "legacy", kind: "load", loadId: "load-c", label: "Legacy", amountCents: 500, sourceType: null, sourceSnapshot: null },
          ],
        })),
      },
    };

    const response = await getSettlements(get("http://x/api/settlements?id=stmt1"));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.lines.map((line: { id: string }) => line.id)).toEqual([
      "older",
      "newer",
      "legacy",
      "plan",
      "manual",
    ]);
  });
});
