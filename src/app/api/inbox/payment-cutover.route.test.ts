import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PostPaymentError } from "@/lib/payments/payment-errors";

const actionMocks = vi.hoisted(() => ({
  single: vi.fn(),
  bulk: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({
  requireRole: vi.fn(async () => ({
    orgId: "org1",
    userId: "user1",
    email: "owner@example.test",
    role: "owner",
  })),
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/inbox/executor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/inbox/executor")>();
  return { ...actual, executeInboxAction: actionMocks.single };
});
vi.mock("@/lib/inbox/bulk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/inbox/bulk")>();
  return { ...actual, executeInboxBulk: actionMocks.bulk };
});

import { POST as singleAction } from "./items/[id]/actions/route";
import { POST as bulkAction } from "./actions/bulk/route";

beforeEach(() => {
  vi.clearAllMocks();
  const error = new PostPaymentError(
    "cutover_pending",
    "Payment updates are temporarily paused for the ACC-1 release cutover",
  );
  actionMocks.single.mockRejectedValue(error);
  actionMocks.bulk.mockRejectedValue(error);
});

describe("Inbox payment actions — ACC-1 cutover response", () => {
  it("returns a retryable 503 for a single action", async () => {
    const response = await singleAction(new NextRequest("http://localhost/api/inbox/items/item1/actions", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "single-cutover-1" },
      body: JSON.stringify({
        actionId: "recon.book_payment",
        expectedVersion: 1,
        expectedFingerprint: "v1:payment-cutover",
        args: {},
      }),
    }), { params: Promise.resolve({ id: "item1" }) });

    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("30");
    await expect(response.json()).resolves.toMatchObject({ reason: "cutover_pending" });
  });

  it("returns a retryable 503 for a bulk action", async () => {
    const response = await bulkAction(new NextRequest("http://localhost/api/inbox/actions/bulk", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "bulk-cutover-1" },
      body: JSON.stringify({
        actionId: "recon.book_payment",
        itemIds: ["item1"],
        typedConfirmationCents: 10_000,
        args: {},
      }),
    }));

    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("30");
    await expect(response.json()).resolves.toMatchObject({ reason: "cutover_pending" });
  });
});
