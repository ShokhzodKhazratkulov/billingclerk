import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ default: {} }));

import { assembleEscrowLines } from "./settlement-escrow";
import { assembleFuelChargebackLines } from "./settlement-fuel-chargeback";
import type { Prisma } from "@prisma/client";

const settled = (sourceType: string, amountCents: number, waivedAt: Date | null = null) => ({ sourceType, amountCents, waivedAt });

function tx(options: { account?: Record<string, unknown> | null; lines?: Array<{ sourceType: string; amountCents: number; waivedAt: Date | null }>; fuel?: Array<Record<string, unknown>> }) {
  return {
    driverEscrowAccount: { findFirst: vi.fn(async () => options.account ?? null) },
    settlementLine: { findMany: vi.fn(async () => options.lines ?? []) },
    fuelTransaction: { findMany: vi.fn(async () => options.fuel ?? []) },
  } as unknown as Prisma.TransactionClient;
}
const plan = { id: "esc1", status: "Active", targetCents: 100_000, perSettlementCents: 25_000, pendingReleaseCents: 0, pendingReleaseReason: null };

describe("escrow as a settlement source", () => {
  it("no plan → no lines; a fresh plan → one contribution deduction at the cap with a snapshot", async () => {
    expect(await assembleEscrowLines(tx({}), "org", "d1")).toEqual([]);
    const lines = await assembleEscrowLines(tx({ account: plan }), "org", "d1");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: "deduction", sourceType: "escrow-contribution", amountCents: 25_000, proposedAmountCents: 25_000, loadId: null, planId: null });
    expect(lines[0]!.sourceSnapshot).toMatchObject({ version: 1, entry: "contribution", balanceBeforeCents: 0, targetCents: 100_000 });
  });
  it("the balance comes from finalized lines (waived contributions excluded) and caps the last contribution", async () => {
    const lines = await assembleEscrowLines(tx({ account: plan, lines: [settled("escrow-contribution", 25_000), settled("escrow-contribution", 25_000), settled("escrow-contribution", 40_000), settled("escrow-contribution", 5_000, new Date()), settled("escrow-release", 0)] }), "org", "d1");
    expect(lines).toHaveLength(1);
    expect(lines[0]!.amountCents).toBe(10_000);
    expect(await assembleEscrowLines(tx({ account: plan, lines: [settled("escrow-contribution", 100_000)] }), "org", "d1")).toEqual([]);
  });
  it("a pending release becomes an escrow-release EARNING line capped by the balance; a Closed plan still pays it", async () => {
    const lines = await assembleEscrowLines(tx({ account: { ...plan, status: "Closed", pendingReleaseCents: 80_000, pendingReleaseReason: "Left the company" }, lines: [settled("escrow-contribution", 50_000)] }), "org", "d1");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: "escrow-release", sourceType: "escrow-release", amountCents: 50_000, label: "Escrow release · Left the company" });
    expect(lines[0]!.sourceSnapshot).toMatchObject({ entry: "release", requestedCents: 80_000, balanceBeforeCents: 50_000 });
  });
});

describe("fuel chargeback as a settlement source", () => {
  it("one deduction per flagged, unbilled, live purchase on or before the period end, with the purchase in the snapshot", async () => {
    const t = tx({ fuel: [{ id: "f1", purchasedOn: new Date("2026-09-02T00:00:00Z"), jurisdiction: "TX", productType: "Diesel", gallonsThousandths: 123_456, totalCents: 41_287, vendorName: "Love's", location: "Amarillo", truck: { unitNumber: "101" } }] });
    const lines = await assembleFuelChargebackLines(t, "org", "d1", new Date("2026-09-07T23:59:59.999Z"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: "deduction", sourceType: "fuel-chargeback", amountCents: 41_287, proposedAmountCents: 41_287, loadId: null });
    expect(lines[0]!.label).toContain("Love's Amarillo TX");
    expect(lines[0]!.label).toContain("123.456 gal");
    expect(lines[0]!.sourceSnapshot).toMatchObject({ version: 1, fuelTransactionId: "f1", purchasedOn: "2026-09-02", truckUnitNumber: "101" });
    const where = (t.fuelTransaction.findMany as unknown as { mock: { calls: Array<[{ where: Record<string, unknown> }]> } }).mock.calls[0]![0].where;
    expect(where).toMatchObject({ orgId: "org", driverId: "d1", chargeback: true, chargebackLineId: null, voidedAt: null, purchasedOn: { lte: new Date("2026-09-07T23:59:59.999Z") } });
  });
});
