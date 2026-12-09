import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  captureError: vi.fn(),
  createMany: vi.fn(),
  findMany: vi.fn(),
  sendExpoPushMessages: vi.fn(),
  updateMany: vi.fn(),
}));

vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/lib/mobile/expo-push", () => ({
  sendExpoPushMessages: mocks.sendExpoPushMessages,
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(
    async (
      _orgId: string,
      callback: (tx: {
        mobileDevice: {
          findMany: typeof mocks.findMany;
          updateMany: typeof mocks.updateMany;
        };
        mobilePushReceipt: { createMany: typeof mocks.createMany };
      }) => Promise<unknown>
    ) =>
      callback({
        mobileDevice: {
          findMany: mocks.findMany,
          updateMany: mocks.updateMany,
        },
        mobilePushReceipt: { createMany: mocks.createMany },
      })
  ),
}));

import {
  deliverDriverAssignmentNotification,
  deliverOperationsMessageNotification,
  scheduleOperationsMessageNotification,
} from "./operations-notifications";

describe("operations push notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.after.mockImplementation(() => undefined);
    mocks.findMany.mockResolvedValue([
      { expoPushToken: "ExponentPushToken[retired-device]" },
    ]);
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.createMany.mockResolvedValue({ count: 1 });
  });

  it("defers message notification I/O until after the mutation response", async () => {
    let deferred: (() => Promise<void>) | undefined;
    mocks.after.mockImplementationOnce((task: () => Promise<void>) => {
      deferred = task;
    });

    scheduleOperationsMessageNotification({
      orgId: "org_1",
      actorUserId: "dispatcher_1",
      actorDriverId: null,
      targetDriverId: "driver_1",
      conversationId: "conversation_1",
      body: "Call dispatch",
    });

    expect(mocks.after).toHaveBeenCalledOnce();
    expect(mocks.findMany).not.toHaveBeenCalled();
    mocks.sendExpoPushMessages.mockResolvedValue({
      failures: [],
      invalidTokens: [],
      receipts: [],
    });
    await deferred?.();
    expect(mocks.findMany).toHaveBeenCalledOnce();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("disables a token rejected as DeviceNotRegistered", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    mocks.sendExpoPushMessages.mockResolvedValue({
      failures: [],
      invalidTokens: ["ExponentPushToken[retired-device]"],
      receipts: [],
    });

    await deliverDriverAssignmentNotification({
      orgId: "org_1",
      driverId: "driver_1",
      loadId: "load_1",
      loadNumber: "BC-10482",
      origin: "Atlanta, GA",
      destination: "Orlando, FL",
    });

    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        orgId: "org_1",
        status: "Active",
        expoPushToken: { in: ["ExponentPushToken[retired-device]"] },
      },
      data: { expoPushToken: null, status: "Disabled" },
    });
    expect(mocks.sendExpoPushMessages).toHaveBeenCalledWith(expect.any(Array), {
      deadlineAt: 4_000,
      maxAttempts: 1,
      timeoutMs: 3_000,
    });
    expect(mocks.captureError).not.toHaveBeenCalled();
  });

  it("reports an HTTP-200 ticket rejection as a delivery failure", async () => {
    mocks.sendExpoPushMessages.mockResolvedValue({
      failures: [
        {
          code: "InvalidCredentials",
          message: "APNs credentials are invalid",
        },
      ],
      invalidTokens: [],
      receipts: [],
    });

    await deliverOperationsMessageNotification({
      orgId: "org_1",
      actorUserId: "dispatcher_1",
      actorDriverId: null,
      targetDriverId: "driver_1",
      conversationId: "conversation_1",
      body: "Call dispatch",
    });

    expect(mocks.captureError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Expo rejected push ticket(s): InvalidCredentials",
      }),
      {
        scope: "mobile.operations.notification",
        extra: { orgId: "org_1", conversationId: "conversation_1" },
      }
    );
  });

  it("persists successful send tickets for terminal receipt processing", async () => {
    mocks.sendExpoPushMessages.mockResolvedValue({
      failures: [],
      invalidTokens: [],
      receipts: [
        {
          id: "receipt_1",
          expoPushToken: "ExponentPushToken[retired-device]",
        },
      ],
    });

    await deliverDriverAssignmentNotification({
      orgId: "org_1",
      driverId: "driver_1",
      loadId: "load_1",
      loadNumber: "BC-10482",
      origin: "Atlanta, GA",
      destination: "Orlando, FL",
    });

    expect(mocks.createMany).toHaveBeenCalledWith({
      data: [
        {
          orgId: "org_1",
          receiptId: "receipt_1",
          expoPushToken: "ExponentPushToken[retired-device]",
          availableAt: expect.any(Date),
        },
      ],
      skipDuplicates: true,
    });
  });
});
