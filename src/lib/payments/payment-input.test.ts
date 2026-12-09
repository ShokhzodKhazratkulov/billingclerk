import { describe, expect, it } from "vitest";
import {
  validatePostPaymentArgs,
  validatePostReversalArgs,
  type PostPaymentArgs,
} from "@/lib/payments/payment-input";

const base = (overrides: Partial<PostPaymentArgs> = {}): PostPaymentArgs => ({
  requestId: "payment-input-test-1",
  financialsId: "fin-1",
  amountCents: 100_00,
  direction: "receipt",
  method: "ach",
  receivedDate: new Date("2026-08-31T00:00:00.000Z"),
  actorKind: "user",
  postedByEmail: "owner@example.com",
  ...overrides,
});

describe("validatePostPaymentArgs", () => {
  it.each(["", "short", " ".repeat(10), "x".repeat(201)])(
    "rejects an invalid durable request id",
    (requestId) => {
      expect(() => validatePostPaymentArgs(base({ requestId })))
        .toThrow(expect.objectContaining({ reason: "invalid_request_id" }));
    },
  );

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648])(
    "rejects an invalid integer-cent amount: %s",
    (amountCents) => {
      expect(() => validatePostPaymentArgs(base({ amountCents })))
        .toThrow(expect.objectContaining({ reason: "invalid_amount" }));
    },
  );

  it("accepts an overpayment exactly as measured", () => {
    expect(validatePostPaymentArgs(base({ amountCents: 110_00 })).amountCents)
      .toBe(110_00);
  });

  it.each([-1, 10.5, 101_00])("rejects an invalid receipt fee: %s", (feeCents) => {
    expect(() => validatePostPaymentArgs(base({ feeCents })))
      .toThrow(expect.objectContaining({ reason: "invalid_fee" }));
  });

  it("permits a known zero fee only on a receipt", () => {
    expect(validatePostPaymentArgs(base({ feeCents: 0 })).feeCents).toBe(0);
    expect(() => validatePostPaymentArgs(base({ direction: "adjustment", feeCents: 1 })))
      .toThrow(expect.objectContaining({ reason: "invalid_fee" }));
  });

  it("accepts a fee equal to the receipt and rejects one cent above it", () => {
    expect(validatePostPaymentArgs(base({ amountCents: 100, feeCents: 100 })).feeCents).toBe(100);
    expect(() => validatePostPaymentArgs(base({ amountCents: 100, feeCents: 101 })))
      .toThrow(expect.objectContaining({ reason: "invalid_fee" }));
  });

  it("requires and closes the short-pay reason vocabulary", () => {
    expect(() => validatePostPaymentArgs(base({ direction: "shortpay" })))
      .toThrow(expect.objectContaining({ reason: "invalid_shortpay_reason" }));
    expect(() => validatePostPaymentArgs(base({
      direction: "shortpay",
      shortPayReasonCode: "invented",
    }))).toThrow(expect.objectContaining({ reason: "invalid_shortpay_reason" }));
    expect(validatePostPaymentArgs(base({
      direction: "shortpay",
      method: "offset",
      shortPayReasonCode: "damage-chargeback",
      claimId: "claim-1",
    })).claimId).toBe("claim-1");
  });

  it("forbids claim links outside damage chargebacks", () => {
    expect(() => validatePostPaymentArgs(base({ claimId: "claim-1" })))
      .toThrow(expect.objectContaining({ reason: "invalid_claim_link" }));
  });

  it("ties actor identity and reconciliation provenance to actorKind", () => {
    expect(() => validatePostPaymentArgs(base({ postedByEmail: "  " })))
      .toThrow(expect.objectContaining({ reason: "invalid_actor_identity" }));
    expect(() => validatePostPaymentArgs(base({
      actorKind: "qbo",
      postedByEmail: "robot@example.com",
    }))).toThrow(expect.objectContaining({ reason: "invalid_actor_identity" }));
    expect(() => validatePostPaymentArgs(base({
      actorKind: "recon-agent",
      postedByEmail: null,
    }))).toThrow(expect.objectContaining({ reason: "provenance_not_found" }));
    expect(validatePostPaymentArgs(base({
      actorKind: "recon-agent",
      postedByEmail: null,
      paymentEvidenceId: " evidence-1 ",
    })).paymentEvidenceId).toBe("evidence-1");
    expect(() => validatePostPaymentArgs(base({ actorKind: "backfill", postedByEmail: null })))
      .toThrow(expect.objectContaining({ reason: "invalid_actor" }));
  });

  it("rejects invalid dates and normalizes optional text", () => {
    expect(() => validatePostPaymentArgs(base({ receivedDate: new Date("bad") })))
      .toThrow(expect.objectContaining({ reason: "invalid_date" }));
    const parsed = validatePostPaymentArgs(base({
      referenceNumber: "  ACH-7  ",
      shortPayNotes: "   ",
    }));
    expect(parsed.referenceNumber).toBe("ACH-7");
    expect(parsed.shortPayNotes).toBeNull();
  });
});

describe("validatePostReversalArgs", () => {
  it("requires a reason and preserves user identity", () => {
    expect(() => validatePostReversalArgs({
      financialsId: "fin-1",
      reversesPaymentId: "pay-1",
      voidReason: " ",
      method: "ach",
      actorKind: "user",
      postedByEmail: "owner@example.com",
    })).toThrow(expect.objectContaining({ reason: "reversal_reason_required" }));

    expect(validatePostReversalArgs({
      financialsId: "fin-1",
      reversesPaymentId: "pay-1",
      voidReason: " duplicate receipt ",
      method: "ach",
      actorKind: "user",
      postedByEmail: "owner@example.com",
    }).voidReason).toBe("duplicate receipt");
  });
});
