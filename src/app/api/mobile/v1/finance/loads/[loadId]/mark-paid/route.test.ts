import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PostPaymentError } from "@/lib/payments/payment-errors";

const actor = {
  orgId: "org1",
  userId: "user1",
  email: "driver@example.test",
  role: "driver",
};
const execute = vi.hoisted(() => vi.fn());
const captureError = vi.hoisted(() => vi.fn());

vi.mock("@/lib/mobile/context", () => ({
  requireMobileContext: vi.fn(async () => actor),
}));
vi.mock("@/lib/mobile/finance-mutations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/mobile/finance-mutations")>();
  return { ...actual, executeMobileMarkPaid: execute };
});
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_orgId: string, run: (tx: unknown) => unknown) => run({})),
}));
vi.mock("@/lib/observe", () => ({ captureError }));

import { POST } from "./route";

function request() {
  return new NextRequest("http://x/api/mobile/v1/finance/loads/load1/mark-paid", {
    method: "POST",
    body: JSON.stringify({ requestId: "mobile-cutover-request", amountCents: 100_00 }),
  });
}

describe("mobile mark-paid route — cutover response", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 503 + Retry-After instead of a generic 500", async () => {
    execute.mockRejectedValueOnce(new PostPaymentError(
      "cutover_pending",
      "Payment posting is briefly paused while the ledger cutover finishes",
    ));

    const response = await POST(request(), { params: Promise.resolve({ loadId: "load1" }) });

    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("30");
    await expect(response.json()).resolves.toMatchObject({ reason: "cutover_pending" });
    expect(captureError).not.toHaveBeenCalled();
  });
});
