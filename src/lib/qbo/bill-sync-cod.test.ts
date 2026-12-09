import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ default: {} }));
vi.mock("@/lib/qbo/client", () => ({ qboFetch: vi.fn(), isQboConfigured: vi.fn(() => false) }));
vi.mock("@/lib/org-config", () => ({ getOrgConfig: vi.fn(), setOrgConfig: vi.fn() }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/with-org", () => ({ withOrg: vi.fn() }));
vi.mock("@/lib/qbo/class-sync", () => ({ ensureDriverClass: vi.fn() }));
vi.mock("@/lib/qbo/sync-health", () => ({ recordPushFailure: vi.fn() }));

import { mapSettlementToBill, type BillLine, type BillSettlement } from "./bill-sync";
import { computePayable } from "@/lib/settlement";

describe("QBO Bill COD payout parity", () => {
  it("maps cod-collected as a negative Bill line so the Bill equals settlement payout", () => {
    const settlement: BillSettlement = {
      id: "settlement_cod_1",
      driverId: "driver1",
      status: "Finalized",
      statementNumber: 8,
      payrollId: "2026-28",
      periodStart: new Date("2026-07-06T00:00:00Z"),
      periodEnd: new Date("2026-07-12T23:59:59Z"),
    };
    const lines: BillLine[] = [
      { kind: "load", label: "Load COD-1", amountCents: 70_000 },
      { kind: "cod-collected", label: "COD collected · Load COD-1", amountCents: 30_000 },
    ];
    const bill = mapSettlementToBill(settlement, lines, "V-9", "ACC-7");
    const mapped = bill.Line as Array<Record<string, unknown>>;
    expect(mapped.map((line) => line.Amount)).toEqual([700, -300]);
    expect(computePayable(lines)).toBe(40_000);
  });

  it("skips a $0 cod-collected line entirely (COD policy off = zero change on deploy)", () => {
    const settlement: BillSettlement = {
      id: "settlement_cod_off",
      driverId: "driver1",
      status: "Finalized",
      statementNumber: 9,
      payrollId: "2026-29",
      periodStart: new Date("2026-07-13T00:00:00Z"),
      periodEnd: new Date("2026-07-19T23:59:59Z"),
    };
    const lines: BillLine[] = [
      { kind: "load", label: "Load COD-off", amountCents: 70_000 },
      { kind: "cod-collected", label: "COD collected · Load COD-off", amountCents: 0 },
    ];
    const bill = mapSettlementToBill(settlement, lines, "V-9", "ACC-7");
    const mapped = bill.Line as Array<Record<string, unknown>>;
    // Only the gross-pay line — the $0 cod-collected line is dropped, so a
    // COD-off org's Bill is byte-identical to pre-PR2 (no cod-collected kind).
    expect(mapped).toHaveLength(1);
    expect(mapped.map((line) => line.Amount)).toEqual([700]);
    expect(mapped.some((line) => (line.Description as string).includes("COD"))).toBe(false);
  });

  it("still maps a nonzero cod-collected line alongside a $0 one (only the zero is dropped)", () => {
    const settlement: BillSettlement = {
      id: "settlement_cod_mixed",
      driverId: "driver1",
      status: "Finalized",
      statementNumber: 10,
      payrollId: "2026-29",
      periodStart: new Date("2026-07-13T00:00:00Z"),
      periodEnd: new Date("2026-07-19T23:59:59Z"),
    };
    const lines: BillLine[] = [
      { kind: "load", label: "Load A", amountCents: 70_000 },
      { kind: "load", label: "Load B", amountCents: 50_000 },
      { kind: "cod-collected", label: "COD collected · Load A", amountCents: 0 },
      { kind: "cod-collected", label: "COD collected · Load B", amountCents: 15_000 },
    ];
    const bill = mapSettlementToBill(settlement, lines, "V-9", "ACC-7");
    const mapped = bill.Line as Array<Record<string, unknown>>;
    // gross line + only the nonzero cod-collected line.
    expect(mapped).toHaveLength(2);
    expect(mapped[1].Description).toBe("COD collected · Load B");
    expect(mapped[1].Amount).toBe(-150);
    expect(computePayable(lines)).toBe(105_000);
  });

  it("ledgerVersion:1 + nonzero COD + negative opening balance: mapped Bill total equals frozen payoutCents cent-exactly", () => {
    // gross 70000, cod-collected 20000 withheld → payable would be 50000, but the
    // frozen v1 ledger is the payout authority: opening balance is negative
    // (driver owed the company from last period) and payoutCents is the frozen
    // truth the mapper must reconcile to, NOT a re-derived computePayable.
    const settlement: BillSettlement = {
      id: "settlement_cod_ledger",
      driverId: "driver1",
      status: "Finalized",
      statementNumber: 11,
      payrollId: "2026-29",
      periodStart: new Date("2026-07-13T00:00:00Z"),
      periodEnd: new Date("2026-07-19T23:59:59Z"),
      ledgerVersion: 1,
      openingBalanceCents: -8_000,
      payoutCents: 42_000, // 70000 - 20000 (cod) - 8000 (opening) = 42000
    };
    const lines: BillLine[] = [
      { kind: "load", label: "Load COD-ledger", amountCents: 70_000 },
      { kind: "cod-collected", label: "COD collected · Load COD-ledger", amountCents: 20_000 },
    ];
    const bill = mapSettlementToBill(settlement, lines, "V-9", "ACC-7");
    const mapped = bill.Line as Array<{ Amount: number }>;
    const totalCents = mapped.reduce((sum, l) => sum + Math.round(l.Amount * 100), 0);
    expect(totalCents).toBe(42_000);
    expect(totalCents).toBe(settlement.payoutCents);
  });
});
