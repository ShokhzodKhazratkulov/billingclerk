import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { session, txFor, patch } from "./test-helpers";

vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn(async () => session) }));
vi.mock("@/lib/audit", () => ({ logAction: vi.fn(async () => {}) }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: vi.fn(async () => {}) }));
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
import { sendStatementEmail } from "@/lib/statement-email";

const sendMail = sendStatementEmail as unknown as ReturnType<typeof vi.fn>;
let consoleInfo: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  consoleInfo = vi.spyOn(console, "info").mockImplementation(() => {});
  sendMail.mockResolvedValue(true);
});

afterEach(() => {
  consoleInfo.mockRestore();
});

function installLaterLedgerBlocker(status: "Finalized" | "Paid") {
  currentTx = txFor("Draft", "Finalized", {
    periodStart: new Date("2026-07-20T00:00:00Z"),
    periodEnd: new Date("2026-07-26T23:59:59Z"),
  });
  const tx = currentTx as ReturnType<typeof txFor>;
  tx.$queryRaw
    .mockResolvedValueOnce([{ id: "stmt1" }])
    .mockResolvedValueOnce([{ id: "drv1" }])
    .mockResolvedValueOnce([{
      id: `later-${status.toLowerCase()}`,
      status,
      periodStart: new Date("2026-07-27T00:00:00Z"),
      periodEnd: new Date("2026-08-02T23:59:59Z"),
      ledgerVersion: 1,
      openingBalanceCents: 5_000,
      closingBalanceCents: 0,
    }]);
  return tx;
}

describe("PATCH /api/settlements chronology blockers", () => {
  it("returns an actionable blocker when a later Finalized statement prevents finalize", async () => {
    const tx = installLaterLedgerBlocker("Finalized");

    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      code: "out_of_order_ledger",
      error: expect.stringMatching(/Void and reissue later statements in reverse chronological order/i),
      blocker: {
        settlementId: "later-finalized",
        status: "Finalized",
        periodStart: "2026-07-27T00:00:00.000Z",
        periodEnd: "2026-08-02T23:59:59.000Z",
      },
    });
    expect(tx.load.updateMany).not.toHaveBeenCalled();
    expect(tx.settlement.updateMany).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
    expect(consoleInfo).toHaveBeenCalledWith("settlement.expected_409", expect.objectContaining({
      code: "out_of_order_ledger",
      blocker: expect.objectContaining({ settlementId: "later-finalized", status: "Finalized" }),
    }));
  });

  it("states the real accounting-correction boundary when a later Paid statement has a carry dependency", async () => {
    const tx = installLaterLedgerBlocker("Paid");

    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      code: "out_of_order_ledger",
      error: expect.stringMatching(/explicit accounting correction/i),
      blocker: {
        settlementId: "later-paid",
        status: "Paid",
        periodStart: "2026-07-27T00:00:00.000Z",
        periodEnd: "2026-08-02T23:59:59.000Z",
      },
    });
    expect(tx.load.updateMany).not.toHaveBeenCalled();
    expect(tx.settlement.updateMany).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("finalizes an earlier positive Draft before a zero-balance Paid chain without rewriting it", async () => {
    const tx = installLaterLedgerBlocker("Paid");
    tx.$queryRaw.mockReset()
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
    const data = tx.settlement.updateMany.mock.calls[0][0].data as Record<string, unknown>;
    expect(data).toMatchObject({
      status: "Finalized",
      openingBalanceCents: 0,
      closingBalanceCents: 0,
    });
    expect(sendMail).toHaveBeenCalledWith("org1", "stmt1");
  });
});
