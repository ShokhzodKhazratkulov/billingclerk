import { describe, expect, it } from "vitest";
import { canSubmitInvoiceCall } from "@/components/invoice-call-dialog";

describe("canSubmitInvoiceCall", () => {
  it("enforces the note bounds", () => {
    expect(canSubmitInvoiceCall("", undefined, "")).toBe(false);
    expect(canSubmitInvoiceCall("x".repeat(500), undefined, "")).toBe(true);
    expect(canSubmitInvoiceCall("x".repeat(501), undefined, "")).toBe(false);
  });

  it("requires a date only for promise-to-pay", () => {
    expect(canSubmitInvoiceCall("AP promised Friday", "promise-to-pay", "")).toBe(false);
    expect(canSubmitInvoiceCall("AP promised Friday", "promise-to-pay", "2026-07-20")).toBe(true);
    expect(canSubmitInvoiceCall("Invoice disputed", "dispute", "")).toBe(true);
  });
});
