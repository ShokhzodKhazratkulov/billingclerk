import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  tx: null as unknown,
  logAction: vi.fn(),
}));

vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, run: (tx: unknown) => unknown) =>
    run(state.tx),
}));
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => state.logAction(...args),
  systemActor: (orgId: string, source: string) => ({ orgId, source }),
}));

import {
  finishGmailCustomerUpdateFailed,
  finishGmailCustomerUpdateSent,
  renewGmailCustomerUpdateDeliveryLease,
} from "@/lib/gmail/customer-update-settlement";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("customer update attempt-generation settlement", () => {
  it("cannot renew an already-expired lease", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    state.tx = {
      gmailCustomerUpdateDelivery: { updateMany },
    };
    const now = new Date("2026-07-19T16:00:00.000Z");
    const expired = new Date("2026-07-19T15:59:59.000Z");

    await expect(
      renewGmailCustomerUpdateDeliveryLease({
        orgId: "org-a",
        deliveryId: "delivery-a",
        attempts: 1,
        expectedLeaseExpiresAt: expired,
        now,
      })
    ).resolves.toBeNull();
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "delivery-a",
          orgId: "org-a",
          status: "Processing",
          attempts: 1,
          leaseExpiresAt: { equals: expired, gt: now },
        },
      })
    );
  });

  it("always rotates the exact lease token when ownership is renewed", async () => {
    state.tx = {
      gmailCustomerUpdateDelivery: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const now = new Date("2026-07-19T16:00:00.000Z");
    const expected = new Date("2026-07-19T16:10:00.000Z");

    await expect(
      renewGmailCustomerUpdateDeliveryLease({
        orgId: "org-a",
        deliveryId: "delivery-a",
        attempts: 1,
        expectedLeaseExpiresAt: expected,
        now,
      })
    ).resolves.toEqual(new Date("2026-07-19T16:10:00.001Z"));
  });

  it("lets provider-confirmed Sent heal only unresolved Unknown of the same generation", async () => {
    const updateMany = vi
      .fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    state.tx = {
      gmailCustomerUpdateDelivery: { updateMany },
    };
    const input = {
      orgId: "org-a",
      deliveryId: "delivery-a",
      attempts: 2,
      payloadHash: "a".repeat(64),
      gmailMessageId: "message-a",
      gmailThreadId: "thread-a",
      now: new Date("2026-07-19T16:00:00.000Z"),
    };

    await expect(finishGmailCustomerUpdateSent(input)).resolves.toBe(true);
    expect(updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          id: "delivery-a",
          orgId: "org-a",
          attempts: 2,
          OR: [
            { status: "Processing" },
            { status: "Unknown", resolution: null },
          ],
        },
        data: expect.objectContaining({ status: "Sent" }),
      })
    );

    await expect(
      finishGmailCustomerUpdateSent({ ...input, attempts: 1 })
    ).resolves.toBe(false);
    expect(state.logAction).toHaveBeenCalledTimes(1);
  });

  it("does not let a stale failure pause policy after losing its generation CAS", async () => {
    const updatePolicy = vi.fn();
    state.tx = {
      gmailCustomerUpdateDelivery: {
        findFirst: vi.fn().mockResolvedValue({
          policyId: "policy-a",
          attempts: 1,
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      gmailCustomerUpdatePolicy: { updateMany: updatePolicy },
    };

    await finishGmailCustomerUpdateFailed({
      orgId: "org-a",
      deliveryId: "delivery-a",
      attempts: 1,
      code: "gmail_send_failed",
      permanent: true,
    });

    expect(updatePolicy).not.toHaveBeenCalled();
  });
});
