import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  settlementFindMany: vi.fn(),
  notificationFindMany: vi.fn(),
  telegramFindMany: vi.fn(),
}));
const { settlementFindMany, notificationFindMany, telegramFindMany } = mocks;

vi.mock("server-only", () => ({}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => fn({
    settlement: { findMany: mocks.settlementFindMany },
    notificationLog: { findMany: mocks.notificationFindMany },
  }),
}));
vi.mock("@/lib/db", () => ({ default: { telegramUser: { findMany: mocks.telegramFindMany } } }));

import { readWeeklyStatementDeliveries } from "./statement-weekly";

beforeEach(() => {
  vi.clearAllMocks();
  settlementFindMany.mockResolvedValue([{ id: "stmt-1", driverId: "driver-1", status: "Finalized" }]);
  notificationFindMany.mockResolvedValue([]);
  telegramFindMany.mockResolvedValue([]);
});

describe("readWeeklyStatementDeliveries", () => {
  it("finds the exact UTC week and reports email-only when Telegram is unlinked", async () => {
    await expect(readWeeklyStatementDeliveries("org-1", "2026-07-13", "2026-07-19")).resolves.toEqual([{
      id: "stmt-1", driverId: "driver-1", status: "Finalized", telegramLinked: false, lastSent: null,
    }]);
    expect(settlementFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        orgId: "org-1",
        periodStart: new Date("2026-07-13T00:00:00.000Z"),
        periodEnd: new Date("2026-07-19T23:59:59.999Z"),
      }),
    }));
    expect(notificationFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        kind: { in: ["statement-delivery-sent-email", "statement-delivery-sent-telegram"] },
      }),
    }));
  });

  it("returns Telegram availability plus the newest channel/timestamp claim", async () => {
    telegramFindMany.mockResolvedValue([{ driverId: "driver-1" }]);
    notificationFindMany.mockResolvedValue([
      { kind: "statement-delivery-sent-telegram", dedupeKey: "stmt-1:req-new", createdAt: new Date("2026-07-15T14:30:00Z") },
      { kind: "statement-delivery-sent-email", dedupeKey: "stmt-1:req-old", createdAt: new Date("2026-07-14T14:30:00Z") },
    ]);
    const result = await readWeeklyStatementDeliveries("org-1", "2026-07-13", "2026-07-19");
    expect(result?.[0]).toMatchObject({
      telegramLinked: true,
      lastSent: { channel: "telegram", sentAt: "2026-07-15T14:30:00.000Z" },
    });
  });

  it("rejects an invalid/reversed period before any database read", async () => {
    await expect(readWeeklyStatementDeliveries("org-1", "2026-07-20", "2026-07-19")).resolves.toBeNull();
    expect(settlementFindMany).not.toHaveBeenCalled();
  });
});
