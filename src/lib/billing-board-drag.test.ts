import { describe, expect, it, vi } from "vitest";
import {
  ALREADY_PAID_DROP_MESSAGE,
  applyPaymentDrop,
  INVALID_PAYMENT_DROP_MESSAGE,
  resolvePaymentDrop,
} from "@/lib/billing-board-drag";

describe("resolvePaymentDrop", () => {
  it.each(["upcoming", "actionRequired"] as const)(
    "requests the governed Mark Paid dialog from %s to Recently Paid",
    (from) => {
      expect(resolvePaymentDrop(from, "recentlyPaid", "Sent")).toEqual({
        kind: "request-mark-paid",
      });
    }
  );

  it("snaps back without side effects when cancelled, outside, or within one section", () => {
    expect(resolvePaymentDrop("upcoming", null, "Sent")).toEqual({ kind: "noop" });
    expect(resolvePaymentDrop("upcoming", "upcoming", "Sent")).toEqual({ kind: "noop" });
  });

  // A non-Paid invalid move keeps the generic "overdue clears itself" copy.
  it.each([
    ["upcoming", "actionRequired", "Sent"],
    ["actionRequired", "upcoming", "Overdue"],
  ] as const)("rejects %s → %s with the generic message", (from, to, status) => {
    expect(resolvePaymentDrop(from, to, status)).toEqual({
      kind: "invalid",
      message: INVALID_PAYMENT_DROP_MESSAGE,
    });
  });

  // An already-Paid card (it sits in Action Required only because it still has a
  // review flag) gets the accurate reason it won't move, not the overdue copy.
  it.each([
    ["recentlyPaid", "upcoming"],
    ["recentlyPaid", "actionRequired"],
    ["actionRequired", "recentlyPaid"],
    ["upcoming", "actionRequired"],
  ] as const)("rejects a Paid card %s → %s with the already-paid message", (from, to) => {
    expect(resolvePaymentDrop(from, to, "Paid")).toEqual({
      kind: "invalid",
      message: ALREADY_PAID_DROP_MESSAGE,
    });
  });

  it("can only call the dialog request or invalid-toast capabilities, never a status writer", () => {
    const requestMarkPaid = vi.fn();
    const showInvalid = vi.fn();
    const row = { id: "load-1" };

    applyPaymentDrop(
      resolvePaymentDrop("upcoming", null, "Sent"),
      row,
      { requestMarkPaid, showInvalid }
    );
    expect(requestMarkPaid).not.toHaveBeenCalled();
    expect(showInvalid).not.toHaveBeenCalled();

    applyPaymentDrop(
      resolvePaymentDrop("upcoming", "recentlyPaid", "Sent"),
      row,
      { requestMarkPaid, showInvalid }
    );
    expect(requestMarkPaid).toHaveBeenCalledWith(row);
    expect(showInvalid).not.toHaveBeenCalled();

    applyPaymentDrop(
      resolvePaymentDrop("upcoming", "actionRequired", "Sent"),
      row,
      { requestMarkPaid, showInvalid }
    );
    expect(showInvalid).toHaveBeenCalledWith(INVALID_PAYMENT_DROP_MESSAGE);
  });
});
