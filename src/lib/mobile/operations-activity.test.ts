import { describe, expect, it, vi } from "vitest";
import type { MobileContext } from "@/lib/mobile/context";
import { listOperationsActivity } from "./operations-activity";

const driver: MobileContext = {
  userId: "user-1",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
  driverId: "driver-1",
};

function fakeTx(loadFound = true) {
  return {
    load: {
      findFirst: vi.fn(async () => (loadFound ? { id: "load-1" } : null)),
    },
    loadWorkflowCommand: {
      findMany: vi.fn(async () => [
        {
          id: "command-1",
          command: "start-transit",
          stateAfter: "InTransit",
          actorRole: "driver",
          createdAt: new Date("2026-07-27T18:00:00.000Z"),
        },
      ]),
    },
    loadException: { findMany: vi.fn(async () => []) },
    operationsConversation: { findMany: vi.fn(async () => []) },
    driverLocationShare: { findMany: vi.fn(async () => []) },
    loadCheckin: {
      findMany: vi.fn(async () => [
        {
          id: "checkin-1",
          source: "gps",
          note: null,
          createdAt: new Date("2026-07-27T18:05:00.000Z"),
          driver: { name: "Driver One" },
        },
      ]),
    },
    auditLog: { findMany: vi.fn(async () => []) },
  };
}

describe("listOperationsActivity", () => {
  it("fails closed when a driver is outside the assigned load scope", async () => {
    const tx = fakeTx(false);
    expect(await listOperationsActivity(driver, "load-1", tx as never)).toBeNull();
    expect(tx.load.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          orgId: "org-1",
          driverId: "driver-1",
        }),
      })
    );
    expect(tx.loadWorkflowCommand.findMany).not.toHaveBeenCalled();
  });

  it("merges sources newest-first without exposing raw audit changes", async () => {
    const events = await listOperationsActivity(
      driver,
      "load-1",
      fakeTx() as never
    );
    expect(events).toMatchObject([
      {
        id: "checkin:checkin-1",
        label: "Location check-in",
        actor: "Driver One",
      },
      {
        id: "workflow:command-1",
        label: "Transit started",
        detail: "State: In Transit",
      },
    ]);
  });
});
