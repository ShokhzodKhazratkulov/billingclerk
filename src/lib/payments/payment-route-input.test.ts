import { describe, expect, it } from "vitest";
import {
  optionalFeeCents,
  paymentPostBodySchema,
  remittanceBatchCreateBodySchema,
  requiredDateDay,
  requiredPositiveCents,
} from "@/lib/payments/payment-route-input";

describe("payment route input", () => {
  const post = {
    requestId: "payment-route-request-1",
    financialsId: "fin-1",
    amount: "500.00",
    direction: "receipt",
    method: "ach",
    receivedDate: "2026-08-31",
  };

  it("accepts the closed wire contract and rejects actor injection / reversal", () => {
    expect(paymentPostBodySchema.safeParse(post).success).toBe(true);
    expect(paymentPostBodySchema.safeParse({ ...post, actorKind: "backfill" }).success).toBe(false);
    expect(paymentPostBodySchema.safeParse({ ...post, direction: "reversal" }).success).toBe(false);
  });

  it.each(["", "garbage", "-1", "0", "500,00"])("rejects invalid required money %j", (value) => {
    expect(() => requiredPositiveCents(value, "amount")).toThrow();
  });

  it("accepts US grouping, preserves known zero fee, and validates semantic days", () => {
    expect(requiredPositiveCents("$1,500.25", "amount")).toBe(150_025);
    expect(optionalFeeCents(0)).toBe(0);
    expect(optionalFeeCents("")).toBeNull();
    expect(requiredDateDay("2026-02-28", "receivedDate").toISOString()).toBe("2026-02-28T00:00:00.000Z");
    expect(() => requiredDateDay("2026-02-30", "receivedDate")).toThrow();
  });

  it("requires a positive stated batch total", () => {
    const parsed = remittanceBatchCreateBodySchema.safeParse({
      requestId: "batch-route-request-1",
      payerLabel: "Broker",
      receivedDate: "2026-08-31",
      statedTotal: "100.00",
      method: "check",
    });
    expect(parsed.success).toBe(true);
    expect(remittanceBatchCreateBodySchema.safeParse({
      payerLabel: "Broker",
      receivedDate: "2026-08-31",
      statedTotal: "100.00",
      method: "check",
    }).success).toBe(false);
  });
});
