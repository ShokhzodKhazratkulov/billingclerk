import { describe, it, expect } from "vitest";
import { payerLabelForDomain } from "./payer-domains";
import { normalizePayerName } from "./normalize";

describe("payerLabelForDomain (precision-v2) — explicit allowlist only", () => {
  it("maps known domains (and sub-domains) to a payer label", () => {
    expect(payerLabelForDomain("acertusdelivers.com")).toBe("Acertus");
    expect(payerLabelForDomain("pay.acertusdelivers.com")).toBe("Acertus");
    expect(payerLabelForDomain("montway.com")).toBe("Montway Auto Transport");
    expect(payerLabelForDomain("metrogistics.com")).toBe("Acertus"); // pre-rebrand alias
  });
  it("returns null for an unknown domain (never guesses)", () => {
    expect(payerLabelForDomain("randomco.example")).toBeNull();
    expect(payerLabelForDomain("")).toBeNull();
    expect(payerLabelForDomain(null)).toBeNull();
  });
  it("labels normalize to the SAME key as the org customer / PAYER_FAMILIES member", () => {
    expect(normalizePayerName(payerLabelForDomain("acertusdelivers.com"))).toBe("ACERTUS");
    expect(normalizePayerName(payerLabelForDomain("montway.com"))).toBe("MONTWAYAUTOTRANSPORT");
  });
});
