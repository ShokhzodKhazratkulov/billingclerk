import { describe, it, expect, vi, beforeEach } from "vitest";

// The driver bot needs a non-empty token to construct (new Bot("") throws).
vi.hoisted(() => {
  process.env.TELEGRAM_DRIVER_BOT_TOKEN = "123:driver-test-token";
});

// Mock prisma: driver-bot.ts reads @/lib/db.telegramUser.findUnique to decide
// linked (any role row) vs unlinked. Driven per test.
const findUnique = vi.fn();
vi.mock("@/lib/db", () => ({
  default: { telegramUser: { findUnique: (...a: unknown[]) => findUnique(...a) } },
}));

// Mock onboardDriver so we assert the drv_ payload ROUTES to it (its own claim
// logic is covered by driver-onboarding.test.ts).
const onboardDriver = vi.fn<(ctx: unknown, token: string) => Promise<void>>(async () => {});
vi.mock("@/lib/telegram/driver-onboarding", () => ({
  onboardDriver: (...a: [unknown, string]) => onboardDriver(...a),
}));

import type { Bot } from "grammy";
import type { Update } from "grammy/types";
import { buildDriverBot } from "./driver-bot";

/**
 * Build a driver bot with a supplied botInfo (skips the network init) and an API
 * transformer that records every outgoing call and returns a fake success. The
 * recorded calls are the assertion surface (sendMessage text/reply_markup,
 * answerCallbackQuery).
 */
function makeBot(): { bot: Bot; calls: Array<{ method: string; payload: Record<string, unknown> }> } {
  const bot = buildDriverBot();
  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    // Minimal ok-shaped response; the values are never asserted on.
    return { ok: true, result: true } as never;
  });
  // Supply botInfo so handleUpdate works without calling bot.init() (no network).
  // Cast: only a handful of UserFromGetMe fields are read by the dispatcher; a
  // full literal would churn on grammy type bumps.
  bot.botInfo = {
    id: 123,
    is_bot: true,
    first_name: "Driver",
    username: "drivercopilot_bot",
  } as unknown as typeof bot.botInfo;
  return { bot, calls };
}

let update_id = 1;
/** A private chat literal (PrivateChat requires first_name). */
const chat = (id: number) => ({ id, type: "private" as const, first_name: "T" });
const sender = (id: number) => ({ id, is_bot: false, first_name: "T" });

/** A message update carrying `text` from `fromId`. When `text` starts with a
 *  slash, a bot_command entity is attached so grammy's command filter matches
 *  (grammy detects commands via message entities, not by string prefix). */
function messageUpdate(fromId: number, text: string): Update {
  const entities = text.startsWith("/")
    ? [{ type: "bot_command" as const, offset: 0, length: text.split(/\s/)[0].length }]
    : undefined;
  return {
    update_id: update_id++,
    message: {
      message_id: 1,
      date: Math.floor(Date.now() / 1000),
      chat: chat(fromId),
      from: sender(fromId),
      text,
      ...(entities ? { entities } : {}),
    },
  } as unknown as Update;
}
/** A document-message update from `fromId`. */
function documentUpdate(fromId: number): Update {
  return {
    update_id: update_id++,
    message: {
      message_id: 1,
      date: Math.floor(Date.now() / 1000),
      chat: chat(fromId),
      from: sender(fromId),
      document: { file_id: "f", file_unique_id: "u" },
    },
  } as unknown as Update;
}
/** A callback-query update from `fromId`. */
function callbackUpdate(fromId: number): Update {
  return {
    update_id: update_id++,
    callback_query: {
      id: "cb1",
      from: sender(fromId),
      chat_instance: "ci",
      data: "anything",
    },
  } as unknown as Update;
}

const sends = (calls: Array<{ method: string; payload: Record<string, unknown> }>) =>
  calls.filter((c) => c.method === "sendMessage");

beforeEach(() => {
  findUnique.mockReset();
  onboardDriver.mockReset();
});

describe("driver bot — /start onboarding payload", () => {
  it("`/start drv_<token>` routes to onboardDriver with the raw token", async () => {
    findUnique.mockResolvedValue(null); // irrelevant — onboarding is mocked
    const { bot } = makeBot();
    const token = "a".repeat(30);
    await bot.handleUpdate(messageUpdate(555, `/start drv_${token}`));
    expect(onboardDriver).toHaveBeenCalledOnce();
    // Second arg is the token WITHOUT the drv_ prefix.
    expect(onboardDriver.mock.calls[0][1]).toBe(token);
  });

  it("a too-short `/start drv_x` payload does NOT onboard (falls through to role-aware)", async () => {
    findUnique.mockResolvedValue(null);
    const { bot, calls } = makeBot();
    await bot.handleUpdate(messageUpdate(555, "/start drv_short"));
    expect(onboardDriver).not.toHaveBeenCalled();
    // Unlinked sender → not-linked nudge.
    expect(sends(calls)[0].payload.text).toMatch(/ask your dispatcher/i);
  });
});

describe("driver bot — bare /start and /help (role-aware)", () => {
  it("linked driver /start → driver help + Open TMS web_app button", async () => {
    findUnique.mockResolvedValue({ id: "tu1" }); // any row = linked
    const { bot, calls } = makeBot();
    await bot.handleUpdate(messageUpdate(555, "/start"));
    const s = sends(calls);
    expect(s).toHaveLength(1);
    expect(s[0].payload.text).toMatch(/driver app/i);
    // Inline keyboard carries a web_app button pointing at /tma.
    const kb = s[0].payload.reply_markup as { inline_keyboard: Array<Array<{ web_app?: { url: string } }>> };
    const url = kb.inline_keyboard[0][0].web_app?.url;
    expect(url).toMatch(/\/tma$/);
  });

  it("linked OWNER-role row also gets the driver surface (owners self-test here)", async () => {
    // The driver bot's identity is the TelegramUser table; a role:"owner" row is
    // still a linked account → same driver surface (no env allowlist here).
    findUnique.mockResolvedValue({ id: "tuOwner" });
    const { bot, calls } = makeBot();
    await bot.handleUpdate(messageUpdate(777, "/help"));
    const s = sends(calls);
    expect(s[0].payload.text).toMatch(/driver app/i);
    expect(s[0].payload.reply_markup).toBeDefined();
  });

  it("unlinked /help → ask-your-dispatcher nudge, no app button", async () => {
    findUnique.mockResolvedValue(null);
    const { bot, calls } = makeBot();
    await bot.handleUpdate(messageUpdate(999, "/help"));
    const s = sends(calls);
    expect(s[0].payload.text).toMatch(/ask your dispatcher/i);
    expect(s[0].payload.reply_markup).toBeUndefined();
  });
});

describe("driver bot — everything else is nudged to the app (no owner surface)", () => {
  it("an owner-style command (/report) is NOT handled — falls to the app nudge", async () => {
    findUnique.mockResolvedValue({ id: "tu1" });
    const { bot, calls } = makeBot();
    await bot.handleUpdate(messageUpdate(555, "/report"));
    // No onboarding, no report — just the generic message nudge + app button.
    expect(onboardDriver).not.toHaveBeenCalled();
    const s = sends(calls);
    expect(s[0].payload.text).toMatch(/use the app/i);
    expect(s[0].payload.reply_markup).toBeDefined();
  });

  it("a free-text message is nudged to the app", async () => {
    findUnique.mockResolvedValue({ id: "tu1" });
    const { bot, calls } = makeBot();
    await bot.handleUpdate(messageUpdate(555, "how much did I make"));
    const s = sends(calls);
    expect(s[0].payload.text).toMatch(/use the app/i);
  });

  it("a document upload is nudged (never ingested)", async () => {
    findUnique.mockResolvedValue({ id: "tu1" });
    const { bot, calls } = makeBot();
    await bot.handleUpdate(documentUpdate(555));
    const s = sends(calls);
    expect(s[0].payload.text).toMatch(/use the app/i);
  });

  it("a callback query is answered (stops spinning) then nudged with the app button", async () => {
    findUnique.mockResolvedValue({ id: "tu1" });
    const { bot, calls } = makeBot();
    await bot.handleUpdate(callbackUpdate(555));
    expect(calls.some((c) => c.method === "answerCallbackQuery")).toBe(true);
    const s = sends(calls);
    expect(s[0].payload.reply_markup).toBeDefined();
  });
});
