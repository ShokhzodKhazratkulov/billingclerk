import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  logActionCritical: vi.fn(async () => undefined),
}));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: mocks.logActionCritical }));

import {
  assignFactor,
  releaseFactor,
} from "@/lib/factoring/assign";

const actor = { orgId: "org_1", role: "accountant", email: "a@example.com", userId: "u_1" };
const audit = { actor, route: "POST /api/factors/assign" };

function factor(overrides: Record<string, unknown> = {}) {
  return {
    id: "factor_1",
    orgId: "org_1",
    name: "Factor One",
    contactEmail: null,
    contactPhone: null,
    remitToAddress: "PO Box 1",
    advanceRatePercent: 95,
    feePercent: 3,
    recourse: true,
    noaStampFileKey: null,
    contractExpiresAt: null,
    archivedAt: null,
    createdAt: new Date("2026-09-01T00:00:00.000Z"),
    updatedAt: new Date("2026-09-01T00:00:00.000Z"),
    _count: { assigned: 1 },
    ...overrides,
  };
}

function financials(assignedFactorId: string | null = null, paymentMethod = "BILL") {
  return {
    id: "fin_1",
    loadId: "load_1",
    assignedFactorId,
    invoiceStatus: "Invoiced",
    invoiceNumber: "INV-1",
    load: { paymentMethod },
  };
}

function tx() {
  return {
    $queryRaw: vi.fn(async () => [{ id: "locked" }]),
    financials: {
      findFirst: vi.fn(),
      update: vi.fn(async () => ({})),
    },
    factor: { findFirst: vi.fn() },
  };
}

beforeEach(() => vi.clearAllMocks());

describe("ACC-5 factor assignment", () => {
  it("locks, assigns, and critically audits without claiming an advance", async () => {
    const client = tx();
    client.financials.findFirst
      .mockResolvedValueOnce(financials())
      .mockResolvedValueOnce({ id: "fin_1", loadId: "load_1", assignedFactor: factor() });
    client.factor.findFirst.mockResolvedValue(factor());

    const result = await assignFactor(
      client as unknown as Prisma.TransactionClient,
      "org_1",
      "fin_1",
      "factor_1",
      audit,
    );

    expect(client.$queryRaw).toHaveBeenCalledTimes(2);
    expect(client.financials.update).toHaveBeenCalledWith({
      where: { id: "fin_1" },
      data: { assignedFactorId: "factor_1" },
    });
    expect(mocks.logActionCritical).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({
        action: "invoice.factor.assign",
        changes: expect.objectContaining({ establishesAdvance: false }),
      }),
      client,
    );
    expect(result.assignedFactor?.name).toBe("Factor One");
  });

  it("refuses a cross-tenant/missing factor before any write", async () => {
    const client = tx();
    client.$queryRaw
      .mockResolvedValueOnce([{ id: "fin_1" }])
      .mockResolvedValueOnce([]);
    client.financials.findFirst.mockResolvedValueOnce(financials());

    await expect(assignFactor(
      client as unknown as Prisma.TransactionClient,
      "org_1",
      "fin_1",
      "factor_other_org",
      audit,
    )).rejects.toMatchObject({ reason: "factor_not_found" });
    expect(client.financials.update).not.toHaveBeenCalled();
  });

  it("refuses archived factors and COD invoices server-side", async () => {
    const archived = tx();
    archived.financials.findFirst.mockResolvedValueOnce(financials());
    archived.factor.findFirst.mockResolvedValue(factor({ archivedAt: new Date() }));
    await expect(assignFactor(
      archived as unknown as Prisma.TransactionClient,
      "org_1",
      "fin_1",
      "factor_1",
      audit,
    )).rejects.toMatchObject({ reason: "factor_archived" });
    expect(archived.financials.update).not.toHaveBeenCalled();

    const cod = tx();
    cod.financials.findFirst.mockResolvedValueOnce(financials(null, "COD"));
    await expect(assignFactor(
      cod as unknown as Prisma.TransactionClient,
      "org_1",
      "fin_1",
      "factor_1",
      audit,
    )).rejects.toMatchObject({ reason: "not_invoiceable" });
    expect(cod.$queryRaw).toHaveBeenCalledTimes(1);
    expect(cod.factor.findFirst).not.toHaveBeenCalled();
  });

  it("allows release from a COD row so a stale assignment is always recoverable", async () => {
    const client = tx();
    client.financials.findFirst
      .mockResolvedValueOnce(financials("factor_1", "COD"))
      .mockResolvedValueOnce({ id: "fin_1", loadId: "load_1", assignedFactor: null });
    const result = await releaseFactor(
      client as unknown as Prisma.TransactionClient,
      "org_1",
      "fin_1",
      { ...audit, route: "POST /api/factors/release" },
    );
    expect(client.financials.update).toHaveBeenCalledWith({
      where: { id: "fin_1" },
      data: { assignedFactorId: null },
    });
    expect(result.assignedFactor).toBeNull();
  });
});
