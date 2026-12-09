import { describe, expect, it } from "vitest";
import { canRevertInvoice, invoiceRevertConfirmation } from "@/components/invoice-revert-dialog";

describe("invoice revert UI rules", () => {
  it.each([
    ["Pending", false],
    ["Invoiced", true],
    ["Sent", true],
    ["Overdue", true],
    ["Paid", false],
  ])("maps %s eligibility to %s", (status, expected) => {
    expect(canRevertInvoice(status)).toBe(expected);
  });

  it("names the load, old invoice number, and un-billed consequence", () => {
    const copy = invoiceRevertConfirmation({
      id: "load1",
      loadNumber: "L-100",
      financials: { invoiceNumber: "INV-42" } as never,
    });
    expect(copy.title).toContain("L-100");
    expect(copy.body).toContain("INV-42");
    expect(copy.body).toContain("back to un-billed");
    expect(copy.body).toContain("Delivered-not-billed");
    expect(copy.body).toContain("does not void an existing QuickBooks invoice");
    expect(copy.body).toContain("retract email");
  });
});
