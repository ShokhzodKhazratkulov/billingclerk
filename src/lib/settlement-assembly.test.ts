import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ default: {} }));

import {
  assembleConfiguredAndProposalLines,
  buildCodPolicySnapshotForFinalize,
} from "./settlement-assembly";

function txFor(options: {
  orgPolicy?: string | null;
  driverPolicy?: "off" | "full" | "companyShare" | null;
  paymentMethod?: string;
  claimCents?: number;
  compensation?: {
    allocationStatus: string;
    allocatedGrossCents: number;
    driverPayCents: number;
    netProfitCents: number;
  } | null;
}) {
  const load = {
    id: "load1",
    orderId: "order1",
    loadNumber: "L-1",
    deliveryDate: new Date("2026-08-13T00:00:00.000Z"),
    paymentMethod: options.paymentMethod ?? "COD",
    claimCents: options.claimCents ?? 0,
    compensation: options.compensation === undefined
      ? {
          allocationStatus: "Confirmed",
          allocatedGrossCents: 100_00,
          driverPayCents: 70_00,
          netProfitCents: 30_00,
        }
      : options.compensation,
  };
  return {
    orgConfig: { findUnique: vi.fn(async () => ({ value: options.orgPolicy ?? "off" })) },
    deductionPlan: { findMany: vi.fn(async () => []) },
    recurringDeduction: { findMany: vi.fn(async () => []) },
    // Wave D sources: no escrow plan, no charged-back fuel in these fixtures.
    driverEscrowAccount: { findFirst: vi.fn(async () => null) },
    fuelTransaction: { findMany: vi.fn(async () => []) },
    load: {
      findMany: vi.fn(async (args: { select?: { distanceMiles?: boolean } }) =>
        args.select?.distanceMiles ? [] : [load]
      ),
    },
  };
}

async function assemble(
  tx: ReturnType<typeof txFor>,
  overrides: Parameters<typeof assembleConfiguredAndProposalLines>[0]["overrides"] = [],
  driverPolicy: "off" | "full" | "companyShare" | null = null
) {
  return assembleConfiguredAndProposalLines({
    orgId: "org1",
    driverId: "driver1",
    driverPolicy,
    loadIds: ["load1"],
    overrides,
    tx: tx as never,
  });
}

describe("settlement proposal assembly", () => {
  it("revalidates COD over the explicit Trip-child coverage union without a load earning line", async () => {
    const tx = txFor({ orgPolicy: "off" });
    const codSnapshot = {
      version: 1,
      allocationStatus: "confirmed",
      orderId: "order1",
      loadNumber: "L-1",
      deliveryDate: "2026-08-13T00:00:00.000Z",
      paymentMethod: "COD",
      allocatedGrossCents: 100_00,
      driverPayCents: 70_00,
      companyShareCents: 30_00,
      orgPolicyAtDraft: "off",
      driverPolicyAtDraft: null,
    } as const;
    await expect(buildCodPolicySnapshotForFinalize({
      tx: tx as never,
      orgId: "org1",
      proposalSchemaVersion: 1,
      loadIds: ["load1"],
      lines: [{
        id: "trip-line",
        kind: "trip",
        loadId: null,
        codPolicy: null,
        policySource: null,
        proposedAmountCents: 50_00,
        amountCents: 50_00,
        sourceType: "trip-pay",
        overrideReason: null,
        sourceSnapshot: { version: 1 },
      }, {
        id: "cod-line",
        kind: "cod-collected",
        loadId: "load1",
        codPolicy: "off",
        policySource: "org",
        proposedAmountCents: 0,
        amountCents: 0,
        sourceType: "cod",
        overrideReason: "Cash recorded",
        sourceSnapshot: codSnapshot,
      }],
    })).resolves.toMatchObject({
      version: 1,
      lines: [expect.objectContaining({ loadId: "load1" })],
    });
    expect(tx.load.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: { in: ["load1"] }, orgId: "org1" },
    }));
  });

  it("default off creates a reviewable zero-dollar COD decision without changing payout", async () => {
    const result = await assemble(txFor({ orgPolicy: null }));
    expect(result.orgPolicy).toBe("off");
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatchObject({
      kind: "cod-collected",
      amountCents: 0,
      proposedAmountCents: 0,
      codPolicy: "off",
      policySource: "org",
      overrideReason: null,
    });
  });

  it("full and companyShare use the confirmed P6 per-load allocation", async () => {
    const full = await assemble(txFor({ orgPolicy: "full" }));
    expect(full.lines[0]).toMatchObject({
      kind: "cod-collected",
      loadId: "load1",
      amountCents: 100_00,
      proposedAmountCents: 100_00,
      codPolicy: "full",
      policySource: "org",
    });

    const share = await assemble(txFor({ orgPolicy: "companyShare" }));
    expect(share.lines[0]).toMatchObject({
      amountCents: 30_00,
      codPolicy: "companyShare",
    });
  });

  it("snapshots plan and recurring inputs instead of relying on mutable templates", async () => {
    const tx = txFor({ paymentMethod: "BILL" });
    tx.deductionPlan.findMany.mockResolvedValueOnce([{
      id: "plan1",
      description: "Insurance escrow",
      totalAmountCents: 30_00,
      installments: 3,
      perInstallmentCents: 10_00,
      appliedCents: 10_00,
      status: "Active",
      createdAt: new Date("2026-07-01T00:00:00Z"),
    } as never]);
    tx.recurringDeduction.findMany.mockResolvedValueOnce([{
      id: "rec1",
      description: "ELD rental",
      category: "Equipment",
      flatCents: 25_00,
      perMileCents: 0,
      active: true,
      createdAt: new Date("2026-07-01T00:00:00Z"),
    } as never]);

    const result = await assemble(tx);
    expect(result.lines[0].sourceSnapshot).toEqual({
      version: 1,
      totalAmountCents: 30_00,
      installments: 3,
      appliedBeforeCents: 10_00,
      remainingAfterCents: 10_00,
    });
    expect(result.lines[1].sourceSnapshot).toEqual({
      version: 1,
      category: "Equipment",
      flatCents: 25_00,
      perMileCents: 0,
      loadedMiles: 0,
    });
  });

  it("driver and per-line overrides win in order and keep the original proposal", async () => {
    const result = await assemble(
      txFor({ orgPolicy: "full" }),
      [{
        loadId: "load1",
        sourceType: "cod",
        action: "adjust",
        codPolicy: "off",
        amountCents: 0,
        reason: "Office collected instead",
      }],
      "companyShare"
    );
    expect(result.lines[0]).toMatchObject({
      proposedAmountCents: 30_00,
      amountCents: 0,
      codPolicy: "off",
      policySource: "line",
      overrideReason: "Office collected instead",
    });
  });

  it("blocks COD proposal when confirmed P6 compensation is absent", async () => {
    await expect(assemble(txFor({ orgPolicy: "full", compensation: null })))
      .rejects.toThrow(/confirmed per-load allocation/i);
  });

  it("keeps default-off legacy COD loads settleable with a zero unavailable-allocation decision", async () => {
    const result = await assemble(txFor({ orgPolicy: "off", compensation: null }));
    expect(result.lines[0]).toMatchObject({
      kind: "cod-collected",
      amountCents: 0,
      codPolicy: "off",
      sourceSnapshot: expect.objectContaining({
        allocationStatus: "unavailable",
        allocatedGrossCents: 0,
        companyShareCents: 0,
      }),
    });
  });

  // OWNER RULE (locked): policy prefills, it does not cap. Recovering more than
  // the company cut is legitimate when the driver hands back more cash; the
  // ceiling is the allocated gross (pinned in the test below).
  it("allows a manual adjustment above the company cut under companyShare", async () => {
    const proposed = await assemble(
      txFor({ orgPolicy: "companyShare" }),
      [{
        loadId: "load1",
        sourceType: "cod",
        action: "adjust",
        amountCents: 30_01,
        reason: "Driver returned more than the company cut",
      }]
    );
    expect(proposed.lines[0]).toMatchObject({
      sourceType: "cod",
      amountCents: 30_01,
      codPolicy: "companyShare",
    });
  });

  it("proposes a removable/adjustable claim deduction tied to its Load", async () => {
    const proposed = await assemble(txFor({ paymentMethod: "BILL", claimCents: 12_34 }));
    expect(proposed.lines[0]).toMatchObject({
      kind: "deduction",
      sourceType: "claim",
      loadId: "load1",
      amountCents: 12_34,
      proposedAmountCents: 12_34,
    });

    const removed = await assemble(
      txFor({ paymentMethod: "BILL", claimCents: 12_34 }),
      [{ loadId: "load1", sourceType: "claim", action: "remove", reason: "Carrier absorbed claim" }]
    );
    expect(removed.lines).toHaveLength(1);
    expect(removed.lines[0]).toMatchObject({
      sourceType: "claim",
      amountCents: 0,
      proposedAmountCents: 12_34,
      overrideReason: "Carrier absorbed claim",
    });
  });

  it("rejects proposal amounts above their server-side source", async () => {
    await expect(assemble(
      txFor({ orgPolicy: "full" }),
      [{ loadId: "load1", sourceType: "cod", action: "adjust", amountCents: 101_00, reason: "Bad" }]
    )).rejects.toThrow(/exceeds the cash collected/i);

    await expect(assemble(
      txFor({ paymentMethod: "BILL", claimCents: 10_00 }),
      [{ loadId: "load1", sourceType: "claim", action: "adjust", amountCents: 11_00, reason: "Bad" }]
    )).rejects.toThrow(/cannot exceed the recorded claim/i);
  });
});

it('COP does not inherit COD payroll recovery even when the organization recovers full COD', async () => {
  const result = await assemble(txFor({ paymentMethod: 'COP', orgPolicy: 'full' }));
  expect(result.lines.filter((line) => line.sourceType === 'cod')).toEqual([]);
});
