import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  appConfigFindUnique: vi.fn(),
  appConfigUpsert: vi.fn(),
  captureError: vi.fn(),
  cursor: null as string | null,
  deleteMany: vi.fn(),
  deviceUpdateMany: vi.fn(),
  findMany: vi.fn(),
  getExpoPushReceipts: vi.fn(),
  organizations: [] as Array<{ id: string }>,
  orgFindFirst: vi.fn(),
  receiptUpdateMany: vi.fn(),
  rootTransaction: vi.fn(),
  rootTransactionOptions: [] as Array<{ timeout: number; maxWait: number }>,
  scopedOrgIds: [] as string[],
  scopedTransactionOptions: [] as Array<
    { timeoutMs?: number; maxWaitMs?: number } | undefined
  >,
  tryAdvisoryLock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  default: {
    $transaction: mocks.rootTransaction,
  },
}));
vi.mock("@/lib/mobile/expo-push", () => ({
  ExpoPushDeadlineExceededError: class ExpoPushDeadlineExceededError extends Error {
    override name = "ExpoPushDeadlineExceededError";
  },
  getExpoPushReceipts: mocks.getExpoPushReceipts,
  isExpoPushDeadlineExceeded: (error: unknown) =>
    error instanceof Error && error.name === "ExpoPushDeadlineExceededError",
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(
    async (
      orgId: string,
      callback: (tx: {
        mobileDevice: { updateMany: typeof mocks.deviceUpdateMany };
        mobilePushReceipt: {
          deleteMany: typeof mocks.deleteMany;
          findMany: typeof mocks.findMany;
          updateMany: typeof mocks.receiptUpdateMany;
        };
      }) => Promise<unknown>,
      options?: { timeoutMs?: number; maxWaitMs?: number }
    ) => {
      mocks.scopedOrgIds.push(orgId);
      mocks.scopedTransactionOptions.push(options);
      return callback({
        mobileDevice: { updateMany: mocks.deviceUpdateMany },
        mobilePushReceipt: {
          deleteMany: mocks.deleteMany,
          findMany: mocks.findMany,
          updateMany: mocks.receiptUpdateMany,
        },
      });
    }
  ),
}));

import {
  processMobilePushReceiptsForOrg,
  runMobilePushReceiptSweep,
} from "./push-receipts";
import { withOrg } from "@/lib/with-org";

const NOW = new Date("2026-08-12T17:00:00.000Z");

describe("mobile push receipt processing", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deleteMany.mockResolvedValue({ count: 0 });
    mocks.deviceUpdateMany.mockResolvedValue({ count: 1 });
    mocks.receiptUpdateMany.mockResolvedValue({ count: 1 });
    mocks.cursor = null;
    mocks.organizations.splice(0, mocks.organizations.length, { id: "org_1" });
    mocks.tryAdvisoryLock.mockResolvedValue([{ locked: true }]);
    mocks.appConfigFindUnique.mockImplementation(async () =>
      mocks.cursor === null ? null : { value: mocks.cursor }
    );
    mocks.appConfigUpsert.mockImplementation(
      async (args: { update: { value: string } }) => {
        mocks.cursor = args.update.value;
        return { id: "push-receipt-cursor" };
      }
    );
    mocks.orgFindFirst.mockImplementation(
      async (args: { where?: { id?: { gt?: string } } }) => {
        const after = args.where?.id?.gt;
        return (
          mocks.organizations.find(
            ({ id }) => after === undefined || id > after
          ) ?? null
        );
      }
    );
    mocks.rootTransaction.mockImplementation(
      async (
        callback: (tx: {
          $queryRaw: typeof mocks.tryAdvisoryLock;
          appConfig: {
            findUnique: typeof mocks.appConfigFindUnique;
            upsert: typeof mocks.appConfigUpsert;
          };
          organization: { findFirst: typeof mocks.orgFindFirst };
        }) => Promise<unknown>,
        options: { timeout: number; maxWait: number }
      ) => {
        mocks.rootTransactionOptions.push(options);
        return callback({
          $queryRaw: mocks.tryAdvisoryLock,
          appConfig: {
            findUnique: mocks.appConfigFindUnique,
            upsert: mocks.appConfigUpsert,
          },
          organization: { findFirst: mocks.orgFindFirst },
        });
      }
    );
    mocks.rootTransactionOptions.length = 0;
    mocks.scopedOrgIds.length = 0;
    mocks.scopedTransactionOptions.length = 0;
  });

  it("settles delivery and disables only the token rejected by APNs", async () => {
    mocks.findMany.mockResolvedValue([
      {
        id: "row_1",
        receiptId: "receipt_1",
        expoPushToken: "ExponentPushToken[ok]",
        attempts: 0,
      },
      {
        id: "row_2",
        receiptId: "receipt_2",
        expoPushToken: "ExponentPushToken[retired]",
        attempts: 1,
      },
    ]);
    mocks.getExpoPushReceipts.mockResolvedValue([
      { id: "receipt_1", status: "ok", code: null, message: null },
      {
        id: "receipt_2",
        status: "error",
        code: "DeviceNotRegistered",
        message: "Device is no longer registered",
      },
    ]);

    await expect(
      processMobilePushReceiptsForOrg("org_1", NOW)
    ).resolves.toMatchObject({
      requested: 2,
      delivered: 1,
      errors: 0,
      disabledDevices: 1,
    });
    expect(mocks.deviceUpdateMany).toHaveBeenCalledWith({
      where: {
        orgId: "org_1",
        status: "Active",
        expoPushToken: "ExponentPushToken[retired]",
      },
      data: { expoPushToken: null, status: "Disabled" },
    });
    expect(mocks.captureError).not.toHaveBeenCalled();
  });

  it("keeps actionable receipt errors in cron health and observability", async () => {
    mocks.findMany.mockResolvedValue([
      {
        id: "row_1",
        receiptId: "receipt_1",
        expoPushToken: "ExponentPushToken[one]",
        attempts: 0,
      },
    ]);
    mocks.getExpoPushReceipts.mockResolvedValue([
      {
        id: "receipt_1",
        status: "error",
        code: "InvalidCredentials",
        message: "APNs credentials are invalid",
      },
    ]);

    await expect(
      processMobilePushReceiptsForOrg("org_1", NOW)
    ).resolves.toMatchObject({ errors: 1, disabledDevices: 0 });
    expect(mocks.deviceUpdateMany).not.toHaveBeenCalled();
    expect(mocks.captureError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Expo push receipt failed: InvalidCredentials",
      }),
      {
        scope: "mobile.push.receipt",
        extra: { orgId: "org_1", code: "InvalidCredentials" },
      }
    );
  });

  it("retries omitted receipts and terminates them after a bounded budget", async () => {
    mocks.findMany.mockResolvedValue([
      {
        id: "row_1",
        receiptId: "receipt_pending",
        expoPushToken: "ExponentPushToken[pending]",
        attempts: 7,
      },
    ]);
    mocks.getExpoPushReceipts.mockResolvedValue([]);

    await expect(
      processMobilePushReceiptsForOrg("org_1", NOW)
    ).resolves.toMatchObject({ requested: 1, missing: 1, pending: 0 });
    expect(mocks.receiptUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "Missing",
          attempts: 8,
          checkedAt: NOW,
        }),
      })
    );
  });

  it("contains one tenant's provider failure and reports it to cron health", async () => {
    mocks.findMany.mockResolvedValue([
      {
        id: "row_1",
        receiptId: "receipt_1",
        expoPushToken: "ExponentPushToken[one]",
        attempts: 0,
      },
    ]);
    mocks.getExpoPushReceipts.mockRejectedValue(new Error("Expo unavailable"));

    await expect(
      runMobilePushReceiptSweep({
        deadlineAt: Date.now() + 60_000,
        now: NOW,
      })
    ).resolves.toMatchObject({ requestFailures: 1 });
    expect(mocks.captureError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Expo unavailable" }),
      {
        scope: "mobile.push.receipt.request",
        extra: { orgId: "org_1" },
      }
    );
  });

  it("recovers a cursor acquisition timeout while the deadline still has time", async () => {
    const timeout = Object.assign(
      new Error("Unable to start a transaction in the given time"),
      { code: "P2028" }
    );
    mocks.rootTransaction.mockRejectedValueOnce(timeout);
    mocks.findMany.mockResolvedValue([]);

    await expect(
      runMobilePushReceiptSweep({
        clock: () => 100,
        deadlineAt: 200,
        now: NOW,
      })
    ).resolves.toMatchObject({
      deadlineReached: false,
      orgs: 1,
      requestFailures: 0,
    });
    expect(mocks.captureError).not.toHaveBeenCalled();
  });

  it("does not disguise exhausted acquisition retries as a spent deadline", async () => {
    const error = Object.assign(new Error(
      "Transaction API error: Unable to start a transaction in the given time."
    ), { code: "P2028" });
    mocks.rootTransaction.mockRejectedValue(error);
    await expect(runMobilePushReceiptSweep({
      clock: () => 100, deadlineAt: 15_000, now: NOW,
    })).rejects.toBe(error);
    expect(mocks.rootTransaction).toHaveBeenCalledTimes(3);
  });

  it("recomputes the deadline before retrying a cursor acquisition", async () => {
    let clock = 100;
    mocks.rootTransaction.mockImplementationOnce(async () => {
      clock = 15_000;
      throw Object.assign(new Error(
        "Unable to start a transaction in the given time."
      ), { code: "P2028" });
    });
    await expect(runMobilePushReceiptSweep({
      clock: () => clock, deadlineAt: 15_000, now: NOW,
    })).resolves.toMatchObject({ deadlineReached: true, orgs: 0 });
    expect(mocks.rootTransaction).toHaveBeenCalledTimes(1);
  });

  it("recovers a tenant read acquisition failure without repeating the read", async () => {
    vi.mocked(withOrg).mockRejectedValueOnce(Object.assign(new Error(
      "Transaction API error: Unable to start a transaction in the given time."
    ), { code: "P2028" }));
    mocks.findMany.mockResolvedValue([]);
    await expect(processMobilePushReceiptsForOrg("org_1", NOW, {
      clock: () => 100, deadlineAt: 15_000,
    })).resolves.toMatchObject({ requested: 0, deadlineReached: false });
    expect(mocks.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.deleteMany).toHaveBeenCalledTimes(1);
  });

  it("recovers settlement acquisition without repeating receipt mutations", async () => {
    vi.mocked(withOrg).mockResolvedValueOnce([]).mockRejectedValueOnce(
      Object.assign(new Error(
        "Transaction API error: Unable to start a transaction in the given time."
      ), { code: "P2028" })
    );
    await expect(processMobilePushReceiptsForOrg("org_1", NOW, {
      clock: () => 100, deadlineAt: 15_000,
    })).resolves.toMatchObject({ requested: 0, deadlineReached: false });
    expect(mocks.deleteMany).toHaveBeenCalledTimes(1);
  });

  it("returns at the absolute deadline when a cursor transaction never settles", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-12T17:00:00.000Z"));
    mocks.rootTransaction.mockReturnValueOnce(
      new Promise<never>(() => undefined)
    );
    const request = runMobilePushReceiptSweep({
      deadlineAt: Date.now() + 100,
      now: NOW,
    });

    await vi.advanceTimersByTimeAsync(75);

    await expect(request).resolves.toMatchObject({
      deadlineReached: true,
      orgs: 0,
    });
  });

  it("returns at the absolute deadline when a tenant database read never settles", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-12T17:00:00.000Z"));
    mocks.findMany.mockReturnValueOnce(new Promise<never>(() => undefined));
    const request = processMobilePushReceiptsForOrg("org_1", NOW, {
      deadlineAt: Date.now() + 100,
    });
    const rejection = expect(request).rejects.toMatchObject({
      name: "ExpoPushDeadlineExceededError",
    });

    await vi.advanceTimersByTimeAsync(75);

    await rejection;
  });

  it("does not disguise an unrelated transaction API error as a deadline", async () => {
    const invariantFailure = Object.assign(
      new Error("Transaction API error: invalid transaction state"),
      { code: "P2028" }
    );
    mocks.rootTransaction.mockRejectedValueOnce(invariantFailure);

    await expect(
      runMobilePushReceiptSweep({
        clock: () => 100,
        deadlineAt: 1_000,
        now: NOW,
      })
    ).rejects.toBe(invariantFailure);
  });

  it("does not wait or advance the cursor when another sweep owns the claim lock", async () => {
    mocks.tryAdvisoryLock.mockResolvedValueOnce([{ locked: false }]);

    await expect(
      runMobilePushReceiptSweep({
        clock: () => 100,
        deadlineAt: 1_000,
        now: NOW,
      })
    ).resolves.toMatchObject({ orgs: 0, deadlineReached: false });
    expect(mocks.appConfigUpsert).not.toHaveBeenCalled();
    expect(mocks.scopedOrgIds).toEqual([]);
  });

  it("reports transport budget exhaustion as a deadline, not a request failure", async () => {
    mocks.findMany.mockResolvedValue([
      {
        id: "row_1",
        receiptId: "receipt_1",
        expoPushToken: "ExponentPushToken[one]",
        attempts: 0,
      },
    ]);
    const deadlineError = new Error("deadline");
    deadlineError.name = "ExpoPushDeadlineExceededError";
    mocks.getExpoPushReceipts.mockRejectedValue(deadlineError);
    const clock = () => 100;

    await expect(
      runMobilePushReceiptSweep({
        clock,
        deadlineAt: 200,
        now: NOW,
      })
    ).resolves.toMatchObject({
      deadlineReached: true,
      requestFailures: 0,
    });
    expect(mocks.getExpoPushReceipts).toHaveBeenCalledWith(["receipt_1"], {
      clock,
      deadlineAt: 200,
    });
    expect(mocks.captureError).not.toHaveBeenCalled();
  });

  it("reports a deadline reached during local receipt settlement", async () => {
    mocks.findMany.mockResolvedValue([]);
    let currentTime = 100;
    const clock = () => currentTime;
    mocks.deleteMany.mockImplementationOnce(async () => {
      currentTime = 200;
      return { count: 0 };
    });

    await expect(
      runMobilePushReceiptSweep({
        clock,
        deadlineAt: 200,
        now: NOW,
      })
    ).resolves.toMatchObject({
      deadlineReached: true,
      // The local transaction reached the boundary before its result could be
      // aggregated, so the sweep must not claim a completed org in telemetry.
      orgs: 0,
      requestFailures: 0,
    });
    expect(mocks.captureError).not.toHaveBeenCalled();
  });

  it("resumes from a durable cursor regardless of scheduler cadence", async () => {
    mocks.organizations.splice(
      0,
      mocks.organizations.length,
      ...Array.from({ length: 6 }, (_, index) => ({ id: `org_${index + 1}` }))
    );
    mocks.findMany.mockResolvedValue([]);
    const clock = () => 0;

    await runMobilePushReceiptSweep({
      clock,
      deadlineAt: 1_000,
      maxOrgs: 2,
      now: new Date(10 * 60_000),
    });
    const firstBatch = [...new Set(mocks.scopedOrgIds)];
    mocks.scopedOrgIds.length = 0;

    await runMobilePushReceiptSweep({
      clock,
      deadlineAt: 1_000,
      maxOrgs: 2,
      now: new Date(12 * 60_000),
    });
    const secondBatch = [...new Set(mocks.scopedOrgIds)];

    expect(firstBatch).toEqual(["org_1", "org_2"]);
    expect(secondBatch).toEqual(["org_3", "org_4"]);
  });

  it("visits every tenant even when each sweep can process only its first org", async () => {
    const orgs = Array.from({ length: 1_000 }, (_, index) => ({
      id: `org_${String(index + 1).padStart(4, "0")}`,
    }));
    mocks.organizations.splice(0, mocks.organizations.length, ...orgs);
    mocks.findMany.mockResolvedValue([]);
    const clock = () => 0;

    for (let invocation = 0; invocation < orgs.length; invocation += 1) {
      await runMobilePushReceiptSweep({
        clock,
        deadlineAt: 1_000,
        maxOrgs: 1,
        // Deliberately use a cadence sharing a divisor with the org count. A
        // wall-clock modulo cursor would visit only half this population.
        now: new Date(invocation * 2 * 60_000),
      });
    }

    expect(new Set(mocks.scopedOrgIds)).toEqual(
      new Set(orgs.map(({ id }) => id))
    );
  });

  it("budgets connection wait plus transaction time inside the deadline", async () => {
    mocks.findMany.mockResolvedValue([]);
    const clock = () => 100;

    await runMobilePushReceiptSweep({
      clock,
      deadlineAt: 1_100,
      maxOrgs: 1,
      now: NOW,
    });

    expect(mocks.rootTransactionOptions).toHaveLength(1);
    expect(mocks.rootTransactionOptions[0].timeout).toBeGreaterThan(0);
    expect(mocks.rootTransactionOptions[0].maxWait).toBeGreaterThan(0);
    expect(
      mocks.rootTransactionOptions[0].timeout +
        mocks.rootTransactionOptions[0].maxWait
    ).toBeLessThanOrEqual(975);
    for (const options of mocks.scopedTransactionOptions) {
      expect((options?.timeoutMs ?? 0) + (options?.maxWaitMs ?? 0)).toBeLessThanOrEqual(
        975
      );
    }
  });
});
