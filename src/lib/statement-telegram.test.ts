import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readStatementForSettlement: vi.fn(),
  renderStatementPdf: vi.fn(),
  sendDriverStatementPdf: vi.fn(),
  findFirst: vi.fn(),
}));
const { readStatementForSettlement, renderStatementPdf, sendDriverStatementPdf, findFirst } = mocks;

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ default: { telegramUser: { findFirst: mocks.findFirst } } }));
vi.mock("@/lib/statement-read", () => ({
  readStatementForSettlement: (...args: unknown[]) => mocks.readStatementForSettlement(...args),
  isStatementDeliverable: (status: string) => status === "Finalized" || status === "Paid",
}));
vi.mock("@/lib/pdf/statement-pdf", () => ({ renderStatementPdf: (...args: unknown[]) => mocks.renderStatementPdf(...args) }));
vi.mock("@/lib/telegram/send-driver", () => ({ sendDriverStatementPdf: (...args: unknown[]) => mocks.sendDriverStatementPdf(...args) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { findDriverTelegramId, sendStatementTelegram } from "./statement-telegram";

const vm = {
  meta: { statementNumber: 42 },
  moneySummary: { payoutCents: 125050 },
};

beforeEach(() => {
  vi.clearAllMocks();
  readStatementForSettlement.mockResolvedValue({ status: "ok", settlementStatus: "Finalized", driverId: "driver-1", vm });
  renderStatementPdf.mockResolvedValue(Buffer.from("%PDF"));
  sendDriverStatementPdf.mockResolvedValue(undefined);
  findFirst.mockResolvedValue({ telegramId: "123" });
});

describe("statement Telegram delivery", () => {
  it("resolves only the org-scoped linked driver account", async () => {
    findFirst.mockResolvedValue({ telegramId: "123" });
    await expect(findDriverTelegramId("org-1", "driver-1")).resolves.toBe("123");
    expect(findFirst).toHaveBeenCalledWith({
      where: { orgId: "org-1", driverId: "driver-1", role: "driver" }, select: { telegramId: true },
    });
  });

  it("renders and sends a protected statement PDF", async () => {
    await expect(sendStatementTelegram("org-1", "stmt-1")).resolves.toBe(true);
    expect(findFirst).toHaveBeenCalledWith({
      where: { orgId: "org-1", driverId: "driver-1", role: "driver" }, select: { telegramId: true },
    });
    expect(sendDriverStatementPdf).toHaveBeenCalledWith(
      "123", expect.any(Buffer), "42.pdf", "Settlement statement #42 · Payout $1,250.50"
    );
  });

  it.each(["Draft", "Voided"])("never renders or sends a %s statement", async (status) => {
    readStatementForSettlement.mockResolvedValue({ status: "ok", settlementStatus: status, vm });
    await expect(sendStatementTelegram("org-1", "stmt-1")).resolves.toBe(false);
    expect(renderStatementPdf).not.toHaveBeenCalled();
    expect(sendDriverStatementPdf).not.toHaveBeenCalled();
  });

  it("does not render or send when the authoritative driver has no current link", async () => {
    findFirst.mockResolvedValue(null);
    await expect(sendStatementTelegram("org-1", "stmt-1")).resolves.toBe(false);
    expect(renderStatementPdf).not.toHaveBeenCalled();
    expect(sendDriverStatementPdf).not.toHaveBeenCalled();
  });
});
