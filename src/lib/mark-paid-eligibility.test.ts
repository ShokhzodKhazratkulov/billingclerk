import { describe, expect, it } from "vitest";
import {
  canMarkPaidRole,
  markPaidIneligibleReason,
} from "@/lib/mark-paid-eligibility";

describe("canMarkPaidRole", () => {
  it("grants owner, admin, accountant", () => {
    expect(canMarkPaidRole("owner")).toBe(true);
    expect(canMarkPaidRole("admin")).toBe(true);
    expect(canMarkPaidRole("accountant")).toBe(true);
  });

  it("denies dispatcher, driver, readonly, unknown, null/undefined", () => {
    expect(canMarkPaidRole("dispatcher")).toBe(false);
    expect(canMarkPaidRole("driver")).toBe(false);
    expect(canMarkPaidRole("readonly")).toBe(false);
    expect(canMarkPaidRole("bogus")).toBe(false);
    expect(canMarkPaidRole(null)).toBe(false);
    expect(canMarkPaidRole(undefined)).toBe(false);
  });
});

describe("markPaidIneligibleReason", () => {
  it("is eligible (null) for a billed, unpaid BILL load", () => {
    const reason = markPaidIneligibleReason({
      paymentMethod: "BILL",
      invoiceNumber: "INV-202607-0001",
      invoiceStatus: "Sent",
      billed: true,
    });
    expect(reason).toBeNull();
  });

  it("flags COD before anything else, even if it also reads Paid", () => {
    const reason = markPaidIneligibleReason({
      paymentMethod: "COD",
      invoiceNumber: null,
      invoiceStatus: "Paid",
      billed: false,
    });
    expect(reason).toBe("cod");
  });

  it("flags an already-Paid load", () => {
    const reason = markPaidIneligibleReason({
      paymentMethod: "BILL",
      invoiceNumber: "INV-202607-0002",
      invoiceStatus: "Paid",
      billed: true,
    });
    expect(reason).toBe("paid");
  });

  it("flags an unbilled (never invoiced) load", () => {
    const reason = markPaidIneligibleReason({
      paymentMethod: "BILL",
      invoiceNumber: null,
      invoiceStatus: "Pending",
      billed: false,
    });
    expect(reason).toBe("unbilled");
  });
});
