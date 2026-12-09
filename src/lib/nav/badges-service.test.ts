import { describe, expect, it, vi } from "vitest";
import { getNavBadgeCounts } from "./badges-service";

const mocks = vi.hoisted(() => ({
  loadCount: vi.fn(),
  financialsCount: vi.fn(),
}));

vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_orgId: string, run: (tx: unknown) => unknown) => {
    return run({
      load: { count: mocks.loadCount },
      financials: { count: mocks.financialsCount },
    });
  }),
}));

describe("getNavBadgeCounts", () => {
  it("computes unassigned and overdue counts using indexed queries", async () => {
    mocks.loadCount.mockResolvedValueOnce(5);
    mocks.financialsCount.mockResolvedValueOnce(2);

    const now = new Date("2026-09-04T12:00:00Z");
    const result = await getNavBadgeCounts("org_test", now);

    expect(result).toEqual({ unassigned: 5, overdue: 2 });

    // Verify unassigned query: orgId, driverId: null, status: Pending or InTransit
    expect(mocks.loadCount).toHaveBeenCalledWith({
      where: {
        orgId: "org_test",
        driverId: null,
        status: { in: ["Pending", "InTransit"] },
      },
    });

    // Verify overdue query: orgId, non-paid invoice, dueDate < cutoff, non-cancelled load, non-COD
    expect(mocks.financialsCount).toHaveBeenCalledWith({
      where: {
        orgId: "org_test",
        invoiceStatus: { not: "Paid" },
        dueDate: { lt: expect.any(Date) },
        load: {
          status: { not: "Cancelled" },
          paymentMethod: { notIn: ["COP", "COD"] },
        },
      },
    });
  });
});
