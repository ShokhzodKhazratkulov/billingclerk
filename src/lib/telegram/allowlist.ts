/**
 * grammY middleware gating the OWNER bot on the sender's Telegram id.
 *
 * Telegram is an open platform — anyone who finds the bot can message it — so we
 * gate on ctx.from.id (the trustworthy sender id) against ALLOWED_TELEGRAM_IDS
 * (env). Fail CLOSED: an empty/unset env means no one is authorized. Org is
 * resolved via resolveOrg (legacy-default fallback for the pre-P5 single owner)
 * and stashed on the context so downstream handlers read ctx.orgId.
 *
 * Drivers do NOT belong here: the driver surface lives on the dedicated driver
 * bot (@drivercopilot_bot, src/lib/telegram/driver-bot.ts), which authorizes on
 * the TelegramUser table. This owner bot is env-allowlist-only; a TelegramUser
 * row (driver OR owner) that is NOT in the env set gets NO access here.
 */
import type { Context, NextFunction } from "grammy";
import { resolveOrg, type OrgContext } from "@/lib/telegram/org-context";

const ALLOWED = new Set(
  (process.env.ALLOWED_TELEGRAM_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s))
    .map(Number)
);

export async function allowlist(ctx: Context, next: NextFunction): Promise<void> {
  const id = ctx.from?.id;
  if (id === undefined) {
    console.warn("⛔ Rejected Telegram update with no sender id.");
    return; // fail closed
  }

  if (!ALLOWED.has(id)) {
    console.warn(`⛔ Rejected unauthorized Telegram user: ${id}`);
    if (ctx.message) {
      await ctx.reply("⛔ Not authorized to use this bot.");
    }
    return;
  }

  const orgId = await resolveOrg(id);
  if (!orgId) {
    console.warn(`⛔ No org resolved for Telegram owner ${id} — refusing.`);
    return;
  }
  const octx = ctx as OrgContext;
  octx.orgId = orgId;
  octx.tgRole = "owner";
  await next();
}
