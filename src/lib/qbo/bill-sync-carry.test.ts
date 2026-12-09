import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ default: {} }));
vi.mock("@/lib/qbo/client", () => ({ qboFetch: vi.fn(), isQboConfigured: vi.fn(() => false) }));
vi.mock("@/lib/org-config", () => ({ getOrgConfig: vi.fn(), setOrgConfig: vi.fn() }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/with-org", () => ({ withOrg: vi.fn() }));
vi.mock("@/lib/qbo/class-sync", () => ({ ensureDriverClass: vi.fn() }));
vi.mock("@/lib/qbo/sync-health", () => ({ recordPushFailure: vi.fn() }));

import { mapSettlementToBill, type BillLine, type BillSettlement } from "./bill-sync";

describe("QBO Bill carry-forward and waive parity", () => {
  it("adds previous debt, omits waived charges, and totals to frozen cash payout", () => {
    const settlement: BillSettlement = {
      id: "settlement-ledger-1",
      driverId: "driver1",
      status: "Finalized",
      statementNumber: 9,
      payrollId: "2026-29",
      periodStart: new Date("2026-07-13T00:00:00Z"),
      periodEnd: new Date("2026-07-19T23:59:59Z"),
      ledgerVersion: 1,
      openingBalanceCents: -30_00,
      payoutCents: 70_00,
    };
    const lines: BillLine[] = [
      { kind: "load", label: "Load 1", amountCents: 100_00 },
      { kind: "deduction", label: "Waived ELD", amountCents: 20_00, waived: true },
    ];
    const bill = mapSettlementToBill(settlement, lines, "V-1", "A-1");
    const mapped = bill.Line as Array<Record<string, unknown>>;
    expect(mapped.map((line) => line.Amount)).toEqual([100, -30]);
    expect(mapped.map((line) => line.Description)).toEqual([
      "Driver pay — statement #9 (2026-29)",
      "Previous settlement balance",
    ]);
    expect(mapped.reduce((sum, line) => sum + Number(line.Amount), 0)).toBe(70);
  });
});
