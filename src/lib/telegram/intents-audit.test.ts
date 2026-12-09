import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  logAction: vi.fn(),
  createInvoice: vi.fn(),
}));

const tx = {
  load: {
    findMany: vi.fn(),
    update: vi.fn(),
  },
};

vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, run: (client: typeof tx) => unknown) => run(tx),
}));
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => mocks.logAction(...args),
  systemActor: (orgId: string, label: string, telegramUserId?: number) => ({
    orgId,
    userId: `system:${label}:${telegramUserId}`,
    email: `${label}@system.local`,
    role: "system",
  }),
}));
vi.mock("@/lib/invoice", () => ({
  createInvoice: (...args: unknown[]) => mocks.createInvoice(...args),
}));
vi.mock("@/lib/telegram/reports", () => ({
  unbilledRows: vi.fn(),
  unbilledText: vi.fn(),
  overdueRows: vi.fn(),
  overdueText: vi.fn(),
  todayData: vi.fn(),
  todayRichHtml: vi.fn(),
  dailyDigestText: vi.fn(),
  loadMargin: vi.fn(),
  revenueData: vi.fn(),
  revenueText: vi.fn(),
  revenueRichHtml: vi.fn(),
  invoiceLookup: vi.fn(),
  driverRows: vi.fn(),
  loadRows: vi.fn(),
  customerRows: vi.fn(),
}));
vi.mock("@/lib/telegram/views", () => ({
  unbilledView: vi.fn(),
  overdueView: vi.fn(),
  driversView: vi.fn(),
  loadsView: vi.fn(),
  customersView: vi.fn(),
}));
vi.mock("@/lib/telegram/send", () => ({ replyRichOrPlain: vi.fn() }));

import { executeIntent } from "@/lib/telegram/intents";

beforeEach(() => {
  vi.clearAllMocks();
  tx.load.findMany.mockResolvedValue([{
    id: "load-a",
    status: "Pending",
    deliveryDate: null,
  }]);
  tx.load.update.mockResolvedValue({
    status: "InTransit",
    deliveryDate: null,
  });
});

describe("Telegram UPDATE_STATUS audit receipt", () => {
  it("records the status change with the same tenant transaction and Telegram actor", async () => {
    const reply = vi.fn(async () => ({}));
    const ctx = {
      orgId: "org-a",
      tgRole: "owner",
      from: { id: 555 },
      reply,
    };

    await executeIntent(ctx as never, {
      intent: "UPDATE_STATUS",
      load_id: "L-1",
      new_status: "in transit",
    } as never);

    expect(tx.load.update).toHaveBeenCalledWith({
      where: { id: "load-a" },
      data: { status: "InTransit" },
      select: { status: true, deliveryDate: true },
    });
    expect(mocks.logAction).toHaveBeenCalledWith(
      {
        orgId: "org-a",
        userId: "system:telegram:555",
        email: "telegram@system.local",
        role: "system",
      },
      {
        action: "load.status.telegram",
        entityType: "Load",
        entityId: "load-a",
        changes: {
          before: { status: "Pending", deliveryDate: null },
          after: { status: "InTransit", deliveryDate: null },
        },
        route: "telegram UPDATE_STATUS",
      },
      tx
    );
    expect(reply).toHaveBeenCalledWith("✅ Load L-1 → InTransit.");
  });
});
