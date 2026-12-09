import { describe, expect, it } from "vitest";
import { resolvePaymentReference } from "./payment-reference";

describe("resolvePaymentReference", () => {
  it("trims and persists a reference on a Paid transition", () => {
    expect(resolvePaymentReference("  Check 1042  ", null, true)).toEqual({
      rejected: false,
      patch: { paymentReference: "Check 1042" },
    });
  });

  it("rejects a drive-by reference on a non-Paid invoice", () => {
    expect(resolvePaymentReference("Check 1042", null, false)).toEqual({ rejected: true, patch: {} });
  });

  it("preserves an existing reconciliation reference and ignores blanks", () => {
    expect(resolvePaymentReference("manual", "QBO: 99", true)).toEqual({ rejected: false, patch: {} });
    expect(resolvePaymentReference("   ", null, true)).toEqual({ rejected: false, patch: {} });
  });
});
