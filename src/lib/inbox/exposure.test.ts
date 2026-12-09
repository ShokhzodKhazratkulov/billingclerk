import { describe, expect, it } from "vitest";
import { priceInvoice } from "./exposure";

describe("priceInvoice", () => {
  it("uses face value as an explicit estimate when both ledger caches are unknown", () => {
    expect(priceInvoice({
      grossRate: 100_000,
      paidAmountCents: null,
      writeOffCents: null,
    })).toEqual({ cents: 100_000, basis: "estimate" });
  });

  it("prices measured exposure after both receipts and approved write-offs", () => {
    expect(priceInvoice({
      grossRate: 100_000,
      paidAmountCents: 60_000,
      writeOffCents: 5_000,
    })).toEqual({ cents: 35_000, basis: "invoice" });
  });

  it("treats a measured write-off with unknown cash as an invoice balance, not an estimate", () => {
    expect(priceInvoice({
      grossRate: 100_000,
      paidAmountCents: null,
      writeOffCents: 5_000,
    })).toEqual({ cents: 95_000, basis: "invoice" });
  });
});
