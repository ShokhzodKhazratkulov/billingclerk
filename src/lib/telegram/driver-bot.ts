/**
 * Driver bot (@drivercopilot_bot) — the DEDICATED driver surface (S1b).
 *
 * A SECOND grammY Bot, on TELEGRAM_DRIVER_BOT_TOKEN, separate from the owner bot
 * (src/lib/telegram/bot.ts on TELEGRAM_BOT_TOKEN). This bot hosts the Mini App
 * and is where drivers onboard + live. The owner bot no longer knows about
 * drivers at all (S1's driver wiring was moved here).
 *
 * Lazy-built for the same reason as the owner bot: `new Bot("")` throws on an
 * empty token, and Next collects page data at build time (token absent), which
 * would fail the build. Built + init'd on first use, cached across warm invokes.
 *
 * SURFACE (whitelist, fail-CLOSED — driver-only, NO env allowlist):
 *  - Identity is the TelegramUser table, NOT an env id set. There is no owner
 *    env allowlist on THIS bot: it is driver-only. A TelegramUser row mapped
 *    role:"owner" is allowed the SAME driver surface (owners self-test via a
 *    driver invite or an owner row); env ALLOWED_TELEGRAM_IDS grants NOTHING
 *    here.
 *  - /start drv_<token> → onboardDriver (points the menu button + welcome at
 *    THIS bot's Mini App).
 *  - /start (bare) + /help → role-aware: a linked driver/owner row gets driver
 *    help + an "Open TMS" Web-App button; an unlinked sender is told to ask
 *    their dispatcher for an invite.
 *  - EVERYTHING else (any other command, callback, document, photo, voice, free
 *    text) → a polite "use the app" nudge + the app button. The Mini App is the
 *    real surface; the chat is not a command surface for drivers.
 *
 * SECURITY: the driver-bot token is never logged. bot.catch logs only; the
 * webhook route owns the HTTP 200.
 */
import { Bot, InlineKeyboard, type CommandContext, type Context } from "grammy";
import { autoRetry } from "@grammyjs/auto-retry";
import prisma from "@/lib/db";
import { onboardDriver } from "@/lib/telegram/driver-onboarding";
import { appUrl, HTML } from "@/lib/telegram/format";
import { captureError } from "@/lib/observe";

let botPromise: Promise<Bot> | null = null;

/** The command menu registered for the DRIVER bot (mirrors
 *  scripts/set-driver-commands.ts). Deliberately minimal: the Mini App is the
 *  surface, so drivers only ever need /start and /help in chat. */
export const DRIVER_BOT_COMMANDS = [
  { command: "start", description: "Connect / open your driver app" },
  { command: "help", description: "How to use your driver app" },
];

/** Web-App launcher URL — the TMA surface (S3), hosted at ${appUrl()}/tma. */
function tmaUrl(): string {
  return appUrl("/tma");
}

/** Inline keyboard with a single Web-App button that opens the Mini App. Web-App
 *  buttons open the TMA in-place inside the DM (no deep param — the TMA reads
 *  start_param only from t.me direct links; a bare open lands on My Loads). */
function openAppKeyboard(): InlineKeyboard {
  return new InlineKeyboard().webApp("📱 Open TMS", tmaUrl());
}

/** Driver help/welcome copy (role-aware surfaces share it). */
const DRIVER_HELP =
  "🚚 <b>Your driver app</b>\n\n" +
  "Tap the button below (or the menu button ☰ next to the message box) to open your workspace:\n\n" +
  "• See your assigned loads\n" +
  "• Run pickup &amp; delivery inspections\n" +
  "• Check in at a stop\n" +
  "• View your latest settlement";

/** Shown to a sender with NO TelegramUser row (not yet onboarded). */
const NOT_LINKED =
  "👋 This is your carrier's driver app.\n\n" +
  "You're not connected yet — ask your dispatcher for an invite link, then tap it to get started.";

/** Regex for a `/start drv_<token>` onboarding payload (base64url, ≥20 chars to
 *  tolerate encoding; the owner bot used the same grammar before S1b). */
const DRIVER_START_PAYLOAD = /^drv_([A-Za-z0-9_-]{20,})$/;

/**
 * Is this Telegram sender a linked user (driver OR owner row)? The driver bot's
 * identity is the TelegramUser table — no env allowlist. A row (any role) means
 * the account is connected to an org and may open the app; no row means unlinked.
 * Read per-update (not cached): a disconnect must take effect on the next message
 * and serverless containers are short-lived anyway.
 */
async function isLinked(telegramId: number | undefined): Promise<boolean> {
  if (telegramId === undefined) return false;
  const row = await prisma.telegramUser.findUnique({
    where: { telegramId: String(telegramId) },
    select: { id: true },
  });
  return row !== null;
}

/** Reply with the driver help + app button (linked) or the not-linked nudge. */
async function replyRoleAware(ctx: CommandContext<Context>): Promise<void> {
  if (await isLinked(ctx.from?.id)) {
    await ctx.reply(DRIVER_HELP, { ...HTML, reply_markup: openAppKeyboard() });
  } else {
    await ctx.reply(NOT_LINKED);
  }
}

/** Construct (but do not init) the driver bot. Exported for unit tests, which
 *  drive updates through `bot.handleUpdate` with a mocked API transformer and a
 *  supplied `botInfo` (no network). Production goes through ensureDriverBot(). */
export function buildDriverBot(): Bot {
  const token = process.env.TELEGRAM_DRIVER_BOT_TOKEN;
  if (!token) {
    throw new Error("TELEGRAM_DRIVER_BOT_TOKEN is not set — the driver bot cannot start.");
  }
  const bot = new Bot(token);

  // Honor Telegram 429s (retry_after) + transient network errors, same as the
  // owner bot. Low retry ceiling: the webhook must finish fast.
  bot.api.config.use(autoRetry({ maxRetryAttempts: 2, maxDelaySeconds: 5 }));

  // --- /start: onboarding entry point + role-aware welcome ---
  // A `drv_<token>` payload (from a t.me/<driverbot>?start=drv_<token> invite)
  // routes to onboarding, which points THIS bot's menu button + welcome at the
  // Mini App. onboardDriver is safe for an owner too (its collision guard replies
  // + aborts). Bare /start → role-aware help.
  bot.command("start", async (ctx) => {
    const payload = ctx.match?.trim() ?? "";
    const m = DRIVER_START_PAYLOAD.exec(payload);
    if (m) {
      await onboardDriver(ctx, m[1]);
      return;
    }
    await replyRoleAware(ctx);
  });

  bot.command("help", async (ctx) => {
    await replyRoleAware(ctx);
  });

  // --- Everything else: the Mini App is the surface, not the chat. ---
  // Any other command, any callback, and all document/photo/voice/text ingestion
  // gets a polite "use the app" nudge. There are NO owner handlers on this bot to
  // reach — drivers never see reports/invoicing/etc. Owner env ids get NO special
  // powers here (driver-only bot).
  bot.on("callback_query", async (ctx) => {
    // Answer so the tap stops spinning. A callback_query has no message context,
    // so ctx.reply would throw ("Missing information for sendMessage") — send the
    // app-button nudge explicitly to the sender's chat instead.
    await ctx.answerCallbackQuery({ text: "Open the app to continue." }).catch(() => {});
    const chatId = ctx.from?.id;
    if (chatId !== undefined) {
      await ctx.api.sendMessage(chatId, "📱 Tap the button below to open your driver app.", {
        reply_markup: openAppKeyboard(),
      });
    }
  });

  bot.on("message", async (ctx) => {
    await ctx.reply("📱 Use the app — tap the button below.", {
      reply_markup: openAppKeyboard(),
    });
  });

  bot.catch((err) => {
    captureError(err.error, {
      scope: "telegram.driver.handler",
      extra: { update_id: err.ctx?.update?.update_id, from: err.ctx?.from?.id },
    });
  });

  return bot;
}

/**
 * Get the initialized driver bot. Constructs + inits once per (cold) container.
 * Self-healing: on failure the cache is cleared so the next call retries rather
 * than caching a rejected promise and failing forever on a warm container.
 */
export function ensureDriverBot(): Promise<Bot> {
  if (!botPromise) {
    botPromise = (async () => {
      const bot = buildDriverBot();
      await bot.init();
      return bot;
    })().catch((e) => {
      botPromise = null;
      throw e;
    });
  }
  return botPromise;
}
