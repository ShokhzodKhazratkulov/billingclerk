import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { deleteDraftLegacyLoadTx, legacyOrderId } from "@/lib/p6/legacy-sync";

const emptyFinancials = {
  id: "fin1",
  invoiceStatus: "Pending",
  invoiceNumber: null,
  invoicedAt: null,
  sentAt: null,
  paidDate: null,
  paidAmountCents: null,
  paymentReference: null,
  qboDocId: null,
  qboStatus: null,
  qboSyncedAt: null,
  qboLastError: null,
  qboAttempts: 0,
};

function deletionTx(overrides: {
  locked?: boolean;
  status?: string;
  orderId?: string | null;
  settledOnSettlementId?: string | null;
  financials?: typeof emptyFinancials | null;
  inspectionCount?: number;
  checkinCount?: number;
  documentCount?: number;
  settlementLineCount?: number;
  dunningEventCount?: number;
  claimCount?: number;
  accidentCount?: number;
  orderFinancials?: typeof emptyFinancials | null;
} = {}) {
  const loadId = "load1";
  const orderId = overrides.orderId === undefined ? legacyOrderId(loadId) : overrides.orderId;
  const tx = {
    $queryRaw: vi.fn(async () => (overrides.locked === false ? [] : [{ id: loadId }])),
    load: {
      findFirst: vi.fn(async () => ({
        id: loadId,
        status: overrides.status ?? "Pending",
        orderId,
        settledOnSettlementId: overrides.settledOnSettlementId ?? null,
        financials: overrides.financials === undefined ? emptyFinancials : overrides.financials,
      })),
      delete: vi.fn(async () => ({})),
    },
    loadInspection: { count: vi.fn(async () => overrides.inspectionCount ?? 0) },
    loadCheckin: { count: vi.fn(async () => overrides.checkinCount ?? 0) },
    document: { count: vi.fn(async () => overrides.documentCount ?? 0) },
    settlementLine: { count: vi.fn(async () => overrides.settlementLineCount ?? 0) },
    dunningEvent: { count: vi.fn(async () => overrides.dunningEventCount ?? 0) },
    claim: { count: vi.fn(async () => overrides.claimCount ?? 0) },
    accident: { count: vi.fn(async () => overrides.accidentCount ?? 0) },
    orderFinancials: {
      findUnique: vi.fn(async () => overrides.orderFinancials ?? null),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
    vehicle: { deleteMany: vi.fn(async () => ({ count: 1 })) },
    loadCompensation: { deleteMany: vi.fn(async () => ({ count: 1 })) },
    order: { update: vi.fn(async () => ({})), delete: vi.fn(async () => ({})) },
  };
  return tx as unknown as Prisma.TransactionClient;
}

describe("deleteDraftLegacyLoadTx", () => {
  it("returns NOT_FOUND without reading an unlocked load", async () => {
    const tx = deletionTx({ locked: false });

    await expect(deleteDraftLegacyLoadTx(tx, "org1", "load1")).resolves.toEqual({
      ok: false,
      reason: "NOT_FOUND",
    });
    expect(tx.load.findFirst).not.toHaveBeenCalled();
  });

  it("rejects operational loads before deleting history", async () => {
    const tx = deletionTx({ status: "Delivered" });

    await expect(deleteDraftLegacyLoadTx(tx, "org1", "load1")).resolves.toEqual({
      ok: false,
      reason: "NOT_DRAFT",
    });
    expect(tx.load.delete).not.toHaveBeenCalled();
  });

  it("deletes a Cancelled load with no operational evidence (D-2026-0720-2)", async () => {
    const tx = deletionTx({ status: "Cancelled" });

    await expect(deleteDraftLegacyLoadTx(tx, "org1", "load1")).resolves.toEqual({ ok: true });
    expect(tx.load.delete).toHaveBeenCalled();
  });

  it("ignores source ratecon documents in the evidence census (D-2026-0720-2)", async () => {
    // The census must exclude kind "ratecon" — a paste/upload-born load carries
    // its source doc from birth and would otherwise NEVER be deletable. The
    // ratecon orphans via Document.loadId onDelete:SetNull, by schema design.
    const tx = deletionTx();

    await expect(deleteDraftLegacyLoadTx(tx, "org1", "load1")).resolves.toEqual({ ok: true });
    expect(tx.document.count).toHaveBeenCalledWith({
      where: { orgId: "org1", loadId: "load1", kind: { not: "ratecon" } },
    });
  });

  it("rejects a load attached to an explicit shared Order", async () => {
    const tx = deletionTx({ orderId: "canonical-order" });

    await expect(deleteDraftLegacyLoadTx(tx, "org1", "load1")).resolves.toEqual({
      ok: false,
      reason: "EXPLICIT_ORDER",
    });
    expect(tx.loadInspection.count).not.toHaveBeenCalled();
  });

  it("rejects invoice evidence even while the load is Pending", async () => {
    const tx = deletionTx({
      financials: { ...emptyFinancials, invoiceStatus: "Invoiced" },
    });

    await expect(deleteDraftLegacyLoadTx(tx, "org1", "load1")).resolves.toEqual({
      ok: false,
      reason: "HAS_EVIDENCE",
      blockers: {
        invoice: true,
        settlement: false,
        inspections: 0,
        checkins: 0,
        documents: 0,
        dunningEvents: 0,
        claims: 0,
        accidents: 0,
      },
    });
    expect(tx.load.delete).not.toHaveBeenCalled();
  });

  it("rejects inspection or settlement evidence", async () => {
    const tx = deletionTx({ inspectionCount: 1, settlementLineCount: 1 });

    await expect(deleteDraftLegacyLoadTx(tx, "org1", "load1")).resolves.toEqual({
      ok: false,
      reason: "HAS_EVIDENCE",
      blockers: {
        invoice: false,
        settlement: true,
        inspections: 1,
        checkins: 0,
        documents: 0,
        dunningEvents: 0,
        claims: 0,
        accidents: 0,
      },
    });
    expect(tx.vehicle.deleteMany).not.toHaveBeenCalled();
  });

  it("rejects a claim on the load — the guard counts ANY status because Claim_orgId_loadId_fkey is a status-blind RESTRICT (SAF-4a, R1-F2)", async () => {
    const tx = deletionTx({ claimCount: 1 });

    await expect(deleteDraftLegacyLoadTx(tx, "org1", "load1")).resolves.toEqual({
      ok: false,
      reason: "HAS_EVIDENCE",
      blockers: {
        invoice: false,
        settlement: false,
        inspections: 0,
        checkins: 0,
        documents: 0,
        dunningEvents: 0,
        claims: 1,
        accidents: 0,
      },
    });
    // The count is taken with NO status filter — a voided claim blocks too.
    expect((tx as unknown as { claim: { count: ReturnType<typeof vi.fn> } }).claim.count).toHaveBeenCalledWith({
      where: { orgId: "org1", loadId: "load1" },
    });
    expect(tx.load.delete).not.toHaveBeenCalled();
    expect(tx.vehicle.deleteMany).not.toHaveBeenCalled();
  });

  it("rejects accident history in every archive state because the Restrict FK is archive-blind (SAF-6 F3)", async () => {
    const tx = deletionTx({ accidentCount: 1 });

    await expect(deleteDraftLegacyLoadTx(tx, "org1", "load1")).resolves.toEqual({
      ok: false,
      reason: "HAS_EVIDENCE",
      blockers: {
        invoice: false,
        settlement: false,
        inspections: 0,
        checkins: 0,
        documents: 0,
        dunningEvents: 0,
        claims: 0,
        accidents: 1,
      },
    });
    expect((tx as unknown as { accident: { count: ReturnType<typeof vi.fn> } }).accident.count)
      .toHaveBeenCalledWith({ where: { orgId: "org1", loadId: "load1" } });
    expect(tx.load.delete).not.toHaveBeenCalled();
  });

  it("rejects document, check-in, or dunning evidence", async () => {
    const tx = deletionTx({ documentCount: 1, checkinCount: 1, dunningEventCount: 1 });

    await expect(deleteDraftLegacyLoadTx(tx, "org1", "load1")).resolves.toEqual({
      ok: false,
      reason: "HAS_EVIDENCE",
      blockers: {
        invoice: false,
        settlement: false,
        inspections: 0,
        checkins: 1,
        documents: 1,
        dunningEvents: 1,
        claims: 0,
        accidents: 0,
      },
    });
    expect(tx.load.delete).not.toHaveBeenCalled();
  });

  it("deletes normalized dependents before the legacy aggregate", async () => {
    const tx = deletionTx();

    await expect(deleteDraftLegacyLoadTx(tx, "org1", "load1")).resolves.toEqual({ ok: true });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(4);
    expect(tx.vehicle.deleteMany).toHaveBeenCalledWith({
      where: { orgId: "org1", orderId: legacyOrderId("load1") },
    });
    expect(tx.loadCompensation.deleteMany).toHaveBeenCalled();
    expect(tx.orderFinancials.deleteMany).toHaveBeenCalled();
    expect(tx.load.delete).toHaveBeenCalledWith({ where: { id: "load1" } });
    expect(tx.order.delete).toHaveBeenCalledWith({ where: { id: legacyOrderId("load1") } });
    expect(vi.mocked(tx.orderFinancials.deleteMany).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(tx.load.delete).mock.invocationCallOrder[0]
    );
  });

  it("deletes an unlinked planning Load without manufacturing an Order", async () => {
    const tx = deletionTx({ orderId: null, financials: null });

    await expect(deleteDraftLegacyLoadTx(tx, "org1", "load1")).resolves.toEqual({ ok: true });
    expect(tx.load.delete).toHaveBeenCalledOnce();
    expect(tx.vehicle.deleteMany).not.toHaveBeenCalled();
    expect(tx.order.delete).not.toHaveBeenCalled();
  });
});
