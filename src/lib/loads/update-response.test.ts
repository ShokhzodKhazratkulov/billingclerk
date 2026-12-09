import { describe, expect, it, vi } from "vitest";
import { PostPaymentError } from "@/lib/payments/payment-errors";

vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const { loadUpdateExceptionResponse } = await import("@/lib/loads/update-response");

describe("loadUpdateExceptionResponse payment cutover", () => {
  it.each(["cutover_pending", "cutover_drift"] as const)(
    "maps %s to a retryable 503",
    async (reason) => {
      const response = loadUpdateExceptionResponse(
        new PostPaymentError(reason, "Payment ledger is reconciling"),
        "PUT",
      );
      expect(response.status).toBe(503);
      expect(response.headers.get("Retry-After")).toBe("30");
      await expect(response.json()).resolves.toEqual({
        error: "Payment ledger is reconciling",
        reason,
      });
    },
  );
});
