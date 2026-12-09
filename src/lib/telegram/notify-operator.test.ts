import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * notify-operator.ts (R4) — the operator (dispatcher) Telegram push used by
 * inbound.ts's "new broker reply" ping. Mirrors notify-driver's contract:
 * unconfigured → silent skip, a send failure → captureError, never a throw.
 * ensureBot() is mocked so no real grammY Bot/network is touched.
 */
const sendMessage = vi.fn(async () => ({}));
const mockEnsureBot = vi.fn(async () => ({ api: { sendMessage } }));

vi.mock("@/lib/telegram/bot", () => ({ ensureBot: () => mockEnsureBot() }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { notifyOperator } from "./notify-operator";
import { captureError } from "@/lib/observe";

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  process.env = { ...ORIGINAL_ENV, DISPATCHER_CHAT_ID: "12345", TELEGRAM_BOT_TOKEN: "tok" };
});

describe("notifyOperator", () => {
  it("sends the text to DISPATCHER_CHAT_ID via the owner bot with HTML parse_mode", async () => {
    await notifyOperator("📨 <b>Broker reply</b> — Acme: RE: Invoice 123");
    expect(mockEnsureBot).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(
      "12345",
      "📨 <b>Broker reply</b> — Acme: RE: Invoice 123",
      expect.objectContaining({ parse_mode: "HTML" })
    );
  });

  it("skips silently when DISPATCHER_CHAT_ID is unset (feature dormant, not an error)", async () => {
    delete process.env.DISPATCHER_CHAT_ID;
    await notifyOperator("text");
    expect(mockEnsureBot).not.toHaveBeenCalled();
    expect(captureError).not.toHaveBeenCalled();
  });

  it("skips silently when TELEGRAM_BOT_TOKEN is unset", async () => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    await notifyOperator("text");
    expect(mockEnsureBot).not.toHaveBeenCalled();
    expect(captureError).not.toHaveBeenCalled();
  });

  it("NEVER throws when the send fails — captures the error instead", async () => {
    sendMessage.mockRejectedValueOnce(new Error("bot was blocked by the user"));
    await expect(notifyOperator("text")).resolves.toBeUndefined();
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: "telegram.notifyOperator" })
    );
  });

  it("NEVER throws when ensureBot() itself rejects (e.g. bad token at cold start)", async () => {
    mockEnsureBot.mockRejectedValueOnce(new Error("TELEGRAM_BOT_TOKEN is not set"));
    await expect(notifyOperator("text")).resolves.toBeUndefined();
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: "telegram.notifyOperator" })
    );
  });
});
