import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  collect: vi.fn(),
  persist: vi.fn(),
  claim: vi.fn(),
  deliver: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/gmail/customer-update-candidates", () => ({
  MAX_GMAIL_CUSTOMER_UPDATE_ORGS_PER_RUN: 100,
  collectGmailCustomerUpdateOrgIds: (...args: unknown[]) =>
    mocks.collect(...args),
  persistGmailCustomerUpdateCursor: (...args: unknown[]) =>
    mocks.persist(...args),
}));
vi.mock("@/lib/gmail/customer-update-outbox", () => ({
  claimNextGmailCustomerUpdate: (...args: unknown[]) =>
    mocks.claim(...args),
}));
vi.mock("@/lib/gmail/customer-update-delivery", () => ({
  deliverGmailCustomerUpdate: (...args: unknown[]) =>
    mocks.deliver(...args),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => mocks.captureError(...args),
}));

import { runGmailCustomerUpdateSweep } from "@/lib/gmail/customer-update-scheduler";

function work(orgId: string, deliveryId: string) {
  return {
    orgId,
    deliveryId,
    policyId: `policy-${orgId}`,
    loadId: `load-${orgId}`,
    gmailConnectionId: `connection-${orgId}`,
    authorizedByUserId: `user-${orgId}`,
    authorizedByEmail: `${orgId}@example.com`,
    authorizedByRole: "dispatcher",
    policySettingsVersion: 1,
    toAddresses: ["customer@example.com"],
    ccAddresses: [],
    subject: "Status update",
    body: "In Transit",
    attachmentManifest: [],
    attempts: 1,
    leaseExpiresAt: new Date("2026-07-19T16:10:00.000Z"),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.persist.mockResolvedValue(undefined);
  mocks.deliver.mockResolvedValue({ status: "sent", replayed: false });
});

describe("customer update scheduler", () => {
  it("gives every candidate a first turn before draining one org", async () => {
    mocks.collect.mockResolvedValue(["org-a", "org-b"]);
    const counts = new Map<string, number>();
    mocks.claim.mockImplementation((orgId: string) => {
      const count = (counts.get(orgId) ?? 0) + 1;
      counts.set(orgId, count);
      return Promise.resolve({
        work: work(orgId, `${orgId}-${count}`),
        paused: 0,
        recovered: 0,
      });
    });

    const result = await runGmailCustomerUpdateSweep({
      maxDeliveries: 3,
      concurrency: 1,
      deadlineAt: 100_000,
      clock: () => 0,
    });

    expect(
      mocks.deliver.mock.calls.map(
        (call) => (call[0] as { deliveryId: string }).deliveryId
      )
    ).toEqual(["org-a-1", "org-b-1", "org-a-2"]);
    expect(result.summary).toEqual(
      expect.objectContaining({
        orgs: 2,
        attempted: 3,
        sent: 3,
        deadlineReached: false,
      })
    );
    expect(mocks.persist).toHaveBeenCalledWith("org-b");
  });

  it("does not start a new batch without provider timeout headroom", async () => {
    mocks.collect.mockResolvedValue(["org-a", "org-b"]);
    mocks.claim.mockImplementation((orgId: string) =>
      Promise.resolve({
        work: work(orgId, `${orgId}-1`),
        paused: 0,
        recovered: 0,
      })
    );
    const clock = vi
      .fn()
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(0)
      .mockReturnValue(5_000);

    const result = await runGmailCustomerUpdateSweep({
      maxDeliveries: 5,
      concurrency: 1,
      deadlineAt: 25_000,
      clock,
    });

    expect(mocks.claim).toHaveBeenCalledTimes(1);
    expect(mocks.persist).toHaveBeenCalledWith("org-a");
    expect(result.summary.deadlineReached).toBe(true);
  });

  it("returns before a hanging claim can starve the parent worker", async () => {
    vi.useFakeTimers();
    try {
      mocks.collect.mockResolvedValue(["org-a"]);
      mocks.claim.mockReturnValue(new Promise(() => undefined));
      const startedAt = Date.now();

      const sweep = runGmailCustomerUpdateSweep({
        maxDeliveries: 1,
        concurrency: 1,
        deadlineAt: startedAt + 25_000,
      });
      await vi.advanceTimersByTimeAsync(24_001);
      const result = await sweep;

      expect(result.summary.deadlineReached).toBe(true);
      expect(result.results).toEqual([
        expect.objectContaining({
          orgId: "org-a",
          status: "error",
          code: "attempt_deadline_exceeded",
        }),
      ]);
      expect(mocks.persist).toHaveBeenCalledWith("org-a");
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds a hanging candidate scan before provider headroom", async () => {
    vi.useFakeTimers();
    try {
      mocks.collect.mockReturnValue(new Promise(() => undefined));
      const startedAt = Date.now();

      const sweep = runGmailCustomerUpdateSweep({
        deadlineAt: startedAt + 25_000,
      });
      await vi.advanceTimersByTimeAsync(3_001);
      const result = await sweep;

      expect(result.summary).toEqual(
        expect.objectContaining({
          attempted: 0,
          errors: 1,
          deadlineReached: true,
        })
      );
      expect(mocks.claim).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds a hanging cursor checkpoint", async () => {
    vi.useFakeTimers();
    try {
      mocks.collect.mockResolvedValue(["org-a"]);
      mocks.claim.mockResolvedValue({
        work: null,
        paused: 0,
        recovered: 0,
      });
      mocks.persist.mockReturnValue(new Promise(() => undefined));
      const startedAt = Date.now();

      const sweep = runGmailCustomerUpdateSweep({
        deadlineAt: startedAt + 25_000,
        concurrency: 1,
      });
      await vi.advanceTimersByTimeAsync(1_001);
      const result = await sweep;

      expect(result.summary.errors).toBe(1);
      expect(mocks.persist).toHaveBeenCalledWith("org-a");
    } finally {
      vi.useRealTimers();
    }
  });
});
