import { beforeEach, describe, expect, it, vi } from "vitest";
import { session, txFor, patch } from "./test-helpers";

const mocks = vi.hoisted(() => ({
  logAction: vi.fn(async () => {}),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn(async () => session) }));
vi.mock("@/lib/audit", () => ({ logAction: mocks.logAction }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: mocks.logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/statement-email", () => ({ sendStatementEmail: vi.fn(async () => true) }));
vi.mock("@/lib/qbo/client", () => ({ isQboConfigured: () => false }));
vi.mock("@/lib/qbo/bill-sync", () => ({
  billDocNumber: vi.fn(() => "STMT-1"),
  pushSettlementBillToQbo: vi.fn(),
}));

let currentTx: unknown;
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => unknown) => fn(currentTx)),
}));

import { PATCH } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PATCH /api/settlements audit and void-reason contract", () => {
  it("locks Driver before the current and ledger Settlement rows", async () => {
    currentTx = txFor("Draft", "Finalized");
    const tx = currentTx as ReturnType<typeof txFor>;

    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));

    expect(res.status).toBe(200);
    const sql = tx.$queryRaw.mock.calls.map((call) =>
      Array.from(call[0] as readonly string[]).join("?")
    );
    expect(sql[0]).toContain('FROM "Driver"');
    expect(sql[1]).toContain('FROM "Settlement"');
    expect(sql[2]).toContain('FROM "Settlement"');
    expect(sql[2]).toContain("status IN ('Finalized', 'Paid')");
  });

  it("requires a trimmed nonblank void reason before writing", async () => {
    currentTx = txFor("Draft", "Voided");

    const res = await PATCH(patch({ id: "stmt1", status: "Voided", voidReason: "   " }));

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      error: "Invalid input",
      issues: [expect.objectContaining({ path: ["voidReason"] })],
    });
    const tx = currentTx as ReturnType<typeof txFor>;
    expect(tx.settlement.updateMany).not.toHaveBeenCalled();
    expect(tx.load.updateMany).not.toHaveBeenCalled();
    expect(mocks.logAction).not.toHaveBeenCalled();
  });

  it("requires a void reason when status is Voided", async () => {
    currentTx = txFor("Draft", "Voided");

    const res = await PATCH(patch({ id: "stmt1", status: "Voided" }));

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      issues: [expect.objectContaining({ path: ["voidReason"] })],
    });
  });

  it.each(["2026-02-30", "2026-02-29", "2026-13-01", "2026-08-12T12:00:00.000Z"])(
    "rejects non-semantic paidDate %s",
    async (paidDate) => {
      currentTx = txFor("Finalized", "Paid");

      const res = await PATCH(patch({ id: "stmt1", status: "Paid", paidDate }));

      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toMatchObject({
        issues: [expect.objectContaining({ path: ["paidDate"] })],
      });
      const tx = currentTx as ReturnType<typeof txFor>;
      expect(tx.settlement.updateMany).not.toHaveBeenCalled();
      expect(mocks.logAction).not.toHaveBeenCalled();
    }
  );

  it("audits finalize status and ledger identity changes", async () => {
    currentTx = txFor("Draft", "Finalized");

    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));

    expect(res.status).toBe(200);
    expect(mocks.logAction).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        changes: {
          before: { status: "Draft" },
          after: expect.objectContaining({
            status: "Finalized",
            statementNumber: 1,
            payrollId: "2026-27",
            ledgerVersion: 1,
            loadCount: 0,
          }),
        },
      }),
      expect.anything()
    );
  });

  it("audits the balance-neutral recovery when an earlier Draft is inserted before Paid history", async () => {
    currentTx = txFor("Draft", "Finalized", {
      periodStart: new Date("2026-07-20T00:00:00Z"),
      periodEnd: new Date("2026-07-26T23:59:59Z"),
    });
    const tx = currentTx as ReturnType<typeof txFor>;
    tx.$queryRaw
      .mockResolvedValueOnce([{ id: "stmt1" }])
      .mockResolvedValueOnce([{ id: "drv1" }])
      .mockResolvedValueOnce([{
        id: "later-paid",
        status: "Paid",
        periodStart: new Date("2026-07-27T00:00:00Z"),
        periodEnd: new Date("2026-08-02T23:59:59Z"),
        ledgerVersion: 1,
        openingBalanceCents: 0,
        closingBalanceCents: 0,
      }]);

    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));

    expect(res.status).toBe(200);
    expect(mocks.logAction).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        action: "settlement.finalized",
        changes: expect.objectContaining({
          after: expect.objectContaining({
            chronologyRecovery: {
              method: "balance-neutral-insertion",
              insertedBefore: expect.objectContaining({
                settlementId: "later-paid",
                status: "Paid",
              }),
            },
          }),
        }),
      }),
      tx
    );
  });

  it("audits paid metadata and notes", async () => {
    currentTx = txFor("Finalized", "Paid");

    const res = await PATCH(patch({
      id: "stmt1",
      status: "Paid",
      paymentMethod: "ACH",
      paidDate: "2026-08-12",
      notes: "Paid by ACH",
    }));

    expect(res.status).toBe(200);
    expect(mocks.logAction).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        changes: {
          before: { status: "Finalized", notes: null, paymentMethod: null, paidDate: null },
          after: {
            status: "Paid",
            notes: "Paid by ACH",
            paymentMethod: "ACH",
            paidDate: "2026-08-12T00:00:00.000Z",
          },
        },
      }),
      expect.anything()
    );
  });

  it("audits void reason and reversal summary with trimmed reason", async () => {
    currentTx = txFor("Finalized", "Voided", {
      lines: [
        { id: "line1", kind: "load", loadId: "load1", amountCents: 10_000, planId: null },
        { id: "line2", kind: "load", loadId: "load2", amountCents: 20_000, planId: null },
      ],
    });
    const tx = currentTx as ReturnType<typeof txFor>;
    tx.load.updateMany.mockResolvedValueOnce({ count: 2 });

    const res = await PATCH(patch({ id: "stmt1", status: "Voided", voidReason: " correction " }));

    expect(res.status).toBe(200);
    expect(mocks.logAction).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        changes: {
          before: { status: "Finalized", voidReason: null },
          after: expect.objectContaining({
            status: "Voided",
            voidReason: "correction",
            reversal: {
              releasedFuelCount: 0,
              restoredReleaseCents: 0,
              releaseRestoreBlocked: false,
              releasedLoadCount: 2,
              releasedTripCount: 0,
              reversedPlanCount: 0,
              qboBillManualCleanupRequired: false,
            },
          }),
        },
      }),
      expect.anything()
    );
  });
});
