import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ default: {} }));

const qboFetch = vi.fn();
vi.mock("@/lib/qbo/client", () => ({
  isQboConfigured: () => true,
  qboFetch: (...args: unknown[]) => qboFetch(...args),
}));
vi.mock("@/lib/org-config", () => ({
  getOrgConfig: vi.fn(async () => "ACC-1"),
  setOrgConfig: vi.fn(),
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/qbo/class-sync", () => ({ ensureDriverClass: vi.fn(async () => null) }));
vi.mock("@/lib/qbo/sync-health", () => ({ recordPushFailure: vi.fn() }));

const settlementFindFirst = vi.fn();
const settlementUpdateMany = vi.fn(async () => ({ count: 1 }));
const auditCreate = vi.fn(async () => ({}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => fn({
    settlement: {
      findFirst: settlementFindFirst,
      updateMany: settlementUpdateMany,
      update: vi.fn(),
    },
    driver: {
      findFirst: vi.fn(async () => ({
        id: "drv_1",
        name: "Ravshan",
        email: null,
        phone: null,
        qboVendorId: "V-1",
      })),
      update: vi.fn(),
    },
    auditLog: { create: auditCreate },
  }),
}));

import { pushSettlementBillToQbo } from "./bill-sync";

describe("QBO push carry-forward handoff", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settlementUpdateMany.mockResolvedValue({ count: 1 });
  });

  it("sends the frozen cash payout, not period net, to QBO", async () => {
    settlementFindFirst.mockResolvedValue({
      id: "settle_carry_abcdef",
      driverId: "drv_1",
      status: "Finalized",
      statementNumber: 9,
      payrollId: "2026-27",
      periodStart: new Date("2026-06-29T00:00:00Z"),
      periodEnd: new Date("2026-07-05T23:59:59Z"),
      qboBillId: null,
      qboStatus: null,
      ledgerVersion: 1,
      openingBalanceCents: -30_000,
      payoutCents: 60_000,
      lines: [
        { kind: "load", label: "Load A", amountCents: 120_000, waivedAt: null, sourceSnapshot: null, recurringDeduction: null },
        { kind: "deduction", label: "Advance", amountCents: 30_000, waivedAt: null, sourceSnapshot: null, recurringDeduction: null },
      ],
    });
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: {} })
      .mockResolvedValueOnce({ Bill: { Id: "BILL-CARRY" } });

    const result = await pushSettlementBillToQbo("org1", "settle_carry_abcdef");

    expect(result).toMatchObject({ ok: true, qboBillId: "BILL-CARRY" });
    const create = qboFetch.mock.calls.find((call) => String(call[1]).startsWith("/bill?"))!;
    const body = JSON.parse((create[2] as { body: string }).body);
    expect(body.Line.reduce(
      (sum: number, line: { Amount: number }) => sum + line.Amount,
      0
    )).toBe(600);
    expect(body.Line).toEqual(expect.arrayContaining([
      expect.objectContaining({ Amount: -300, Description: "Previous settlement balance" }),
    ]));
  });
});
