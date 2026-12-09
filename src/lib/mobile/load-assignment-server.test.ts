import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  deliverDriverAssignmentNotification: vi.fn(),
  notifyDriverAssigned: vi.fn(),
}));

vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/lib/mobile/operations-notifications", () => ({
  deliverDriverAssignmentNotification: mocks.deliverDriverAssignmentNotification,
}));
vi.mock("@/lib/telegram/notify-driver", () => ({
  notifyDriverAssigned: mocks.notifyDriverAssigned,
}));

import {
  notifyNewLoadAssignment,
  scheduleNewLoadAssignmentNotification,
} from "./load-assignment-server";

const assignedLoad = {
  id: "load_1",
  driverId: "driver_1",
  loadNumber: "BC-10482",
  vehicleInfo: "2025 BMW X5",
  origin: "Atlanta, GA",
  destination: "Orlando, FL",
  pickupDate: new Date("2026-08-12T12:00:00.000Z"),
};

describe("post-commit load assignment notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.after.mockImplementation(() => undefined);
    mocks.deliverDriverAssignmentNotification.mockResolvedValue(undefined);
    mocks.notifyDriverAssigned.mockResolvedValue(undefined);
  });

  it("registers provider work after the response instead of awaiting it inline", async () => {
    let deferred: (() => Promise<void>) | undefined;
    mocks.after.mockImplementationOnce((task: () => Promise<void>) => {
      deferred = task;
    });

    scheduleNewLoadAssignmentNotification({
      orgId: "org_1",
      previousDriverId: null,
      load: assignedLoad,
    });

    expect(mocks.after).toHaveBeenCalledOnce();
    expect(mocks.notifyDriverAssigned).not.toHaveBeenCalled();
    expect(mocks.deliverDriverAssignmentNotification).not.toHaveBeenCalled();
    await deferred?.();
    expect(mocks.notifyDriverAssigned).toHaveBeenCalledOnce();
    expect(mocks.deliverDriverAssignmentNotification).toHaveBeenCalledOnce();
  });

  it("sends both Telegram and mobile push for an initial assignment", async () => {
    await notifyNewLoadAssignment({
      orgId: "org_1",
      previousDriverId: null,
      load: assignedLoad,
    });

    expect(mocks.notifyDriverAssigned).toHaveBeenCalledOnce();
    expect(mocks.deliverDriverAssignmentNotification).toHaveBeenCalledWith({
      orgId: "org_1",
      driverId: "driver_1",
      loadId: "load_1",
      loadNumber: "BC-10482",
      origin: "Atlanta, GA",
      destination: "Orlando, FL",
    });
  });

  it("starts mobile push without waiting for Telegram to settle", async () => {
    let releaseTelegram: (() => void) | undefined;
    mocks.notifyDriverAssigned.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseTelegram = resolve;
        })
    );

    const notification = notifyNewLoadAssignment({
      orgId: "org_1",
      previousDriverId: null,
      load: assignedLoad,
    });
    await vi.waitFor(() => {
      expect(mocks.deliverDriverAssignmentNotification).toHaveBeenCalledOnce();
    });

    releaseTelegram?.();
    await notification;
  });

  it("does not notify an unchanged or unassigned driver", async () => {
    await notifyNewLoadAssignment({
      orgId: "org_1",
      previousDriverId: "driver_1",
      load: assignedLoad,
    });
    await notifyNewLoadAssignment({
      orgId: "org_1",
      previousDriverId: "driver_1",
      load: { ...assignedLoad, driverId: null },
    });

    expect(mocks.notifyDriverAssigned).not.toHaveBeenCalled();
    expect(mocks.deliverDriverAssignmentNotification).not.toHaveBeenCalled();
  });
});
