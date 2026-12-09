import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { claimPaymentReference } from "./claim-payment-reference";

function tx(count: number, winner: string | null = null) {
  const updateMany = vi.fn(async () => ({ count }));
  const findFirst = vi.fn(async () => ({ paymentReference: winner }));
  return {
    value: { financials: { updateMany, findFirst } } as unknown as Prisma.TransactionClient,
    updateMany,
    findFirst,
  };
}

describe("claimPaymentReference", () => {
  it("claims an empty reference with an org-scoped conditional update", async () => {
    const mock = tx(1);
    await expect(claimPaymentReference(mock.value, "org1", "fin1", "Check 1042"))
      .resolves.toBe("Check 1042");
    expect(mock.updateMany).toHaveBeenCalledWith({
      where: {
        id: "fin1",
        orgId: "org1",
        OR: [{ paymentReference: null }, { paymentReference: "" }],
      },
      data: { paymentReference: "Check 1042" },
    });
    expect(mock.findFirst).not.toHaveBeenCalled();
  });

  it("preserves and returns a concurrent reconciliation winner", async () => {
    const mock = tx(0, "QBO: 99");
    await expect(claimPaymentReference(mock.value, "org1", "fin1", "Check 1042"))
      .resolves.toBe("QBO: 99");
    expect(mock.findFirst).toHaveBeenCalledWith({
      where: { id: "fin1", orgId: "org1" },
      select: { paymentReference: true },
    });
  });
});
