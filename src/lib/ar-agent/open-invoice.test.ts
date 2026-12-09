import { describe, expect, it } from "vitest";
import { collectibleArBalanceCents } from "@/lib/ar-agent/open-invoice";

describe("collectibleArBalanceCents", () => {
  it("feeds the AR agent the remaining balance after receipt and write-off", () => {
    expect(collectibleArBalanceCents({
      grossRate: 100_000,
      paidAmountCents: 60_000,
      writeOffCents: 5_000,
    })).toBe(35_000);
  });

  it("keeps unmeasured legacy invoices at face value and drops covered rows", () => {
    expect(collectibleArBalanceCents({
      grossRate: 100_000,
      paidAmountCents: null,
      writeOffCents: null,
    })).toBe(100_000);
    expect(collectibleArBalanceCents({
      grossRate: 100_000,
      paidAmountCents: 95_000,
      writeOffCents: 5_000,
    })).toBeNull();
  });
});
