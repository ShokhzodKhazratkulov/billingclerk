import { beforeEach, describe, expect, it, vi } from "vitest";

const captureError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/observe", () => ({ captureError }));

import { MoneyError } from "@/lib/money";
import { PostPaymentError } from "@/lib/payments/payment-errors";
import { paymentRouteError } from "@/lib/payments/payment-route-support";

beforeEach(() => vi.clearAllMocks());

describe("paymentRouteError", () => {
  it.each([
    [new MoneyError("bad money"), 400],
    [new TypeError("bad body"), 400],
    [new PostPaymentError("not_found", "missing"), 404],
    [new PostPaymentError("invalid_amount", "bad amount"), 400],
    [new PostPaymentError("invoice_sealed", "sealed"), 409],
    [new PostPaymentError("cutover_pending", "briefly paused"), 503],
    [new PostPaymentError("cutover_drift", "reconciling"), 503],
    [{ code: "P2002" }, 409],
    [{ code: "23514" }, 422],
  ] as const)("maps a governed refusal to HTTP %s", async (error, status) => {
    const response = paymentRouteError(error, "test.payment");
    expect(response.status).toBe(status);
    expect(captureError).not.toHaveBeenCalled();
  });

  it("captures an unknown failure and returns a non-leaking 500", async () => {
    const error = new Error("database password must not escape");
    const response = paymentRouteError(error, "test.payment");

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "Payment operation failed" });
    expect(captureError).toHaveBeenCalledWith(error, { scope: "test.payment" });
  });
});
