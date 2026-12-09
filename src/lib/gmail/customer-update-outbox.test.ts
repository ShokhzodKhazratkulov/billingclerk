import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ tx: null as unknown }));

vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, run: (tx: unknown) => unknown) =>
    run(state.tx),
}));

import { claimNextGmailCustomerUpdate } from "@/lib/gmail/customer-update-outbox";

const now = new Date("2026-07-19T16:00:00.000Z");
const staleLease = new Date("2026-07-19T15:59:00.000Z");
const staleUpdatedAt = new Date("2026-07-19T15:50:00.000Z");

function staleDelivery() {
  return {
    id: "delivery-stale",
    orgId: "org-a",
    policyId: "policy-a",
    gmailConnectionId: "connection-a",
    attempts: 1,
    leaseExpiresAt: staleLease,
    updatedAt: staleUpdatedAt,
    policy: { authorizedByUserId: "user-a" },
  };
}

function emptySweepQueries() {
  return vi
    .fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([]);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("customer update outbox eligibility", () => {
  it.each([
    {
      name: "Sent",
      attempt: {
        status: "Sent",
        gmailMessageId: "message-a",
        gmailThreadId: "thread-a",
        updatedAt: new Date("2026-07-19T15:58:30.000Z"),
      },
      expectedStatus: "Sent",
    },
    {
      name: "Failed",
      attempt: null,
      expectedStatus: "Failed",
    },
    {
      name: "Unknown",
      attempt: {
        status: "Processing",
        gmailMessageId: null,
        gmailThreadId: null,
        updatedAt: staleUpdatedAt,
      },
      expectedStatus: "Unknown",
    },
  ])(
    "reconciles an owned stale generation to $name",
    async ({ attempt, expectedStatus }) => {
      const updateMany = vi.fn().mockResolvedValue({ count: 1 });
      const updatePolicy = vi.fn().mockResolvedValue({});
      state.tx = {
        gmailCustomerUpdateDelivery: {
          findMany: vi.fn().mockResolvedValue([staleDelivery()]),
          updateMany,
        },
        gmailCustomerUpdatePolicy: { update: updatePolicy },
        gmailSendAttempt: {
          findUnique: vi.fn().mockResolvedValue(attempt),
        },
        $queryRaw: emptySweepQueries(),
      };

      const result = await claimNextGmailCustomerUpdate("org-a", now);

      expect(result).toEqual({ work: null, paused: 0, recovered: 1 });
      expect(updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: "delivery-stale",
            orgId: "org-a",
            status: "Processing",
            attempts: 1,
            leaseExpiresAt: staleLease,
            updatedAt: staleUpdatedAt,
          },
          data: expect.objectContaining({ status: expectedStatus }),
        })
      );
      expect(updatePolicy).toHaveBeenCalledTimes(
        expectedStatus === "Unknown" ? 1 : 0
      );
    }
  );

  it("does not overwrite a generation that changed after the stale snapshot", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    const updatePolicy = vi.fn();
    state.tx = {
      gmailCustomerUpdateDelivery: {
        findMany: vi.fn().mockResolvedValue([staleDelivery()]),
        updateMany,
      },
      gmailCustomerUpdatePolicy: { update: updatePolicy },
      gmailSendAttempt: {
        findUnique: vi.fn().mockResolvedValue({
          status: "Processing",
          gmailMessageId: null,
          gmailThreadId: null,
        }),
      },
      $queryRaw: emptySweepQueries(),
    };

    const result = await claimNextGmailCustomerUpdate("org-a", now);

    expect(result).toEqual({ work: null, paused: 0, recovered: 0 });
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "Processing",
          attempts: 1,
          leaseExpiresAt: staleLease,
          updatedAt: staleUpdatedAt,
        }),
      })
    );
    expect(updatePolicy).not.toHaveBeenCalled();
  });

  it("cancels Pending/Failed rows when terminal or inactive policies pause", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    state.tx = {
      gmailCustomerUpdateDelivery: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany,
      },
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ id: "terminal-policy" }])
        .mockResolvedValueOnce([{ id: "inactive-policy" }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]),
    };

    const result = await claimNextGmailCustomerUpdate("org-a", now);

    expect(result).toEqual({ work: null, paused: 2, recovered: 0 });
    expect(updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          policyId: { in: ["terminal-policy"] },
          status: { in: ["Pending", "Failed"] },
        }),
        data: expect.objectContaining({
          status: "Cancelled",
          lastErrorCode: "load_terminal",
        }),
      })
    );
    expect(updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          policyId: { in: ["inactive-policy"] },
          status: { in: ["Pending", "Failed"] },
        }),
        data: expect.objectContaining({
          status: "Cancelled",
          lastErrorCode: "gmail_connection_not_active",
        }),
      })
    );
  });

  it("rechecks a load that became terminal after candidate selection", async () => {
    const updatePolicy = vi.fn().mockResolvedValue({});
    const updateDeliveries = vi.fn().mockResolvedValue({ count: 0 });
    state.tx = {
      gmailCustomerUpdateDelivery: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: updateDeliveries,
      },
      gmailCustomerUpdatePolicy: {
        findFirst: vi.fn().mockResolvedValue({
          id: "policy-a",
          orgId: "org-a",
          loadId: "load-a",
          gmailConnectionId: "connection-a",
          enabled: true,
          nextRunAt: now,
          settingsVersion: 3,
          inTransitOnly: true,
          suppressWhenDelayed: true,
          load: {
            id: "load-a",
            status: "Delivered",
            delayReason: null,
            checkins: [],
            documents: [],
          },
          org: { name: "Carrier" },
        }),
        update: updatePolicy,
      },
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        // The first eligibility SELECT observed InTransit, but the relation
        // re-read above observes Delivered.
        .mockResolvedValueOnce([{ id: "policy-a" }]),
    };

    const result = await claimNextGmailCustomerUpdate("org-a", now);

    expect(result).toEqual({ work: null, paused: 1, recovered: 0 });
    expect(updatePolicy).toHaveBeenCalledWith({
      where: { id: "policy-a" },
      data: expect.objectContaining({
        enabled: false,
        attentionCode: "load_terminal",
        settingsVersion: { increment: 1 },
      }),
    });
    expect(updateDeliveries).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "Cancelled" }),
      })
    );
  });
});
