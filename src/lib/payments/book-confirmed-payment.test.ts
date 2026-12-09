import { beforeEach, describe, expect, it, vi } from "vitest";

const { markPaidTx, logActionCritical } = vi.hoisted(() => ({
  markPaidTx: vi.fn(),
  logActionCritical: vi.fn(),
}));

vi.mock("@/lib/financials/mark-paid", () => ({ markPaidTx }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical }));

import { bookConfirmedPaymentTx } from "@/lib/payments/book-confirmed-payment";

const tx = { marker: "same transaction" } as never;
const actor = {
  orgId: "org-1",
  userId: "system:billing-audit",
  email: "billing-audit@system.local",
  role: "system",
};
const input = {
  requestId: "billing-audit-20260803:fin-1",
  financialsId: "fin-1",
  amountCents: 100_000,
  paidDate: new Date("2026-08-31T12:00:00.000Z"),
  paymentReference: "ACH-1",
  verifiedAgainst: { loadNumber: "L-1", documentAmountCents: 100_000 },
};
const result = {
  before: { invoiceStatus: "Sent", paidAmountCents: null },
  after: { invoiceStatus: "Paid", paidAmountCents: 100_000 },
  paymentId: "payment-1",
  deduplicated: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  markPaidTx.mockResolvedValue(result);
  logActionCritical.mockResolvedValue(undefined);
});

describe("bookConfirmedPaymentTx", () => {
  it("keeps the durable request, ledger write, and critical audit on one tx", async () => {
    await expect(bookConfirmedPaymentTx(tx, "org-1", actor, input))
      .resolves.toEqual(result);
    expect(markPaidTx).toHaveBeenCalledWith(tx, "org-1", expect.objectContaining({
      requestId: input.requestId,
      financialsId: "fin-1",
      amountCents: 100_000,
      paymentReference: "ACH-1",
    }));
    expect(logActionCritical).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({
        action: "financials.mark_paid",
        entityId: "fin-1",
        changes: expect.objectContaining({ verifiedAgainst: input.verifiedAgainst }),
      }),
      tx,
    );
  });

  it("does not duplicate the critical audit for an exact payment replay", async () => {
    markPaidTx.mockResolvedValue({ ...result, deduplicated: true });
    await bookConfirmedPaymentTx(tx, "org-1", actor, input);
    expect(logActionCritical).not.toHaveBeenCalled();
  });

  it("propagates a critical-audit refusal so the caller transaction rolls back", async () => {
    logActionCritical.mockRejectedValue(new Error("audit unavailable"));
    await expect(bookConfirmedPaymentTx(tx, "org-1", actor, input))
      .rejects.toThrow("audit unavailable");
  });
});

// The audit command decides from a snapshot taken before its loop; onlyIfUnpaid re-decides on
// the LOCKED live row (Opus review of the 2026-09-10 audit: a card approved mid-run got a second
// full receipt, and a voided-then-replayed requestId was reported as booked).
describe("bookConfirmedPaymentTx onlyIfUnpaid", () => {
  const calls: string[] = [];
  const liveTx = (row: { invoiceStatus: string; paidAmountCents: number | null } | null) => ({
    $queryRaw: vi.fn(async () => { calls.push("lock"); return []; }),
    financials: { findFirst: vi.fn(async () => { calls.push("read"); return row; }) },
  }) as never;
  const guarded = { ...input, onlyIfUnpaid: true };

  beforeEach(() => {
    calls.length = 0;
    markPaidTx.mockImplementation(async () => { calls.push("post"); return result; });
  });

  it("locks, then reads, then posts an unpaid invoice", async () => {
    await expect(bookConfirmedPaymentTx(liveTx({ invoiceStatus: "Sent", paidAmountCents: null }), "org-1", actor, guarded))
      .resolves.toEqual(result);
    expect(calls).toEqual(["lock", "read", "post"]);
    expect(logActionCritical).toHaveBeenCalledTimes(1);
  });

  it("refuses an invoice that went Paid after the snapshot", async () => {
    await expect(bookConfirmedPaymentTx(liveTx({ invoiceStatus: "Paid", paidAmountCents: 100_000 }), "org-1", actor, guarded))
      .rejects.toMatchObject({ name: "ConfirmedPaymentRefused", reason: "already_paid" });
    expect(markPaidTx).not.toHaveBeenCalled();
    expect(logActionCritical).not.toHaveBeenCalled();
  });

  it("refuses an invoice that already carries a partial receipt", async () => {
    await expect(bookConfirmedPaymentTx(liveTx({ invoiceStatus: "Sent", paidAmountCents: 41_710 }), "org-1", actor, guarded))
      .rejects.toMatchObject({ reason: "already_receipted" });
    expect(markPaidTx).not.toHaveBeenCalled();
  });

  it("refuses a replay that posted nothing instead of reporting it booked", async () => {
    markPaidTx.mockResolvedValue({ ...result, deduplicated: true });
    await expect(bookConfirmedPaymentTx(liveTx({ invoiceStatus: "Sent", paidAmountCents: null }), "org-1", actor, guarded))
      .rejects.toMatchObject({ reason: "replayed" });
    expect(logActionCritical).not.toHaveBeenCalled();
  });

  it("leaves a missing row to markPaidTx's typed not_found", async () => {
    await bookConfirmedPaymentTx(liveTx(null), "org-1", actor, guarded);
    expect(calls).toEqual(["lock", "read", "post"]);
  });
});
