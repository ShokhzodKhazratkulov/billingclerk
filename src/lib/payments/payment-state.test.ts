import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { deriveCanonicalPaymentState } from "@/lib/payments/payment-state";

describe("deriveCanonicalPaymentState", () => {
  it("closes a billed invoice from receipt plus write-off coverage", () => {
    expect(deriveCanonicalPaymentState({
      grossRate: 1_000_000,
      invoiceStatus: "Sent",
      paymentMethod: "BILL",
      receiptCents: 968_800,
      receiptCount: 1,
      writeOffCents: 31_200,
      writeOffCount: 1,
    })).toEqual({
      paidAmountCents: 968_800,
      writeOffCents: 31_200,
      invoiceStatus: "Paid",
      fullyCovered: true,
    });
  });

  it("reopens under-covered BILL and COD invoices with strict null caches", () => {
    const base = {
      grossRate: 100_000,
      invoiceStatus: "Paid",
      receiptCents: 0,
      receiptCount: 0,
      writeOffCents: 0,
      writeOffCount: 0,
    };
    expect(deriveCanonicalPaymentState({ ...base, paymentMethod: "BILL" }))
      .toEqual({
        paidAmountCents: null,
        writeOffCents: null,
        invoiceStatus: "Sent",
        fullyCovered: false,
      });
    expect(deriveCanonicalPaymentState({ ...base, paymentMethod: "COD" }).invoiceStatus)
      .toBe("Pending");
  });

  it("does not mark Paid at the haul gross when approved accessorials remain open", () => {
    expect(deriveCanonicalPaymentState({
      grossRate: 100_000,
      invoiceAccessorialCents: 25_000,
      invoiceStatus: "Sent",
      paymentMethod: "BILL",
      receiptCents: 100_000,
      receiptCount: 1,
      writeOffCents: 0,
      writeOffCount: 0,
    })).toEqual({
      paidAmountCents: 100_000,
      writeOffCents: 0,
      invoiceStatus: "Sent",
      fullyCovered: false,
    });
  });

  it("is a zero-server-import module", () => {
    const source = readFileSync(
      path.join(process.cwd(), "src/lib/payments/payment-state.ts"),
      "utf8",
    );
    const imports = Array.from(source.matchAll(/from\s+["']([^"']+)["']/g))
      .map((match) => match[1]);
    expect(imports).toEqual(["@/lib/collection-method", "@/lib/money"]);
    const collectionSource = readFileSync(new URL("../collection-method.ts", import.meta.url), "utf8");
    expect(collectionSource).not.toMatch(/^import /m);
  });
});
