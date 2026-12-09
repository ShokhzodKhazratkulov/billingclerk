/**
 * Telegram → Organization resolution (multi-tenant bot, P5).
 *
 * The bot has no web session, so the TelegramUser table IS its tenant identity
 * map: a Telegram sender id resolves to exactly one orgId. Before P5 every
 * handler used a hardcoded BOT_ORG_ID="org_default", so a second carrier's
 * bot-ingested loads, /assign, status updates, and reports all misrouted to
 * org_default — cross-tenant contamination the moment carrier #2 onboarded.
 *
 * This module resolves the org ONCE per update (in the allowlist middleware,
 * which already runs first on every update) and stashes it on a flavored
 * Context so every downstream handler reads `ctx.orgId` instead of a const.
 *
 * TelegramUser is deliberately RLS-EXCLUDED (see the P3 RLS migration): it must
 * be read by telegramId to RESOLVE the org BEFORE the `app.current_org` GUC can
 * be set (chicken-and-egg). The allowlist on ctx.from.id is its access gate.
 */
import type { Context } from "grammy";
import prisma from "@/lib/db";

/** Legacy single-tenant org seeded in migration 20260628224138. The owner whose
 *  Telegram id predates the TelegramUser mapping falls back here so the existing
 *  single carrier keeps working after this change (backward compatibility). */
export const LEGACY_ORG_ID = "org_default";

/**
 * grammY context flavor for the OWNER bot. orgId is resolved by the allowlist
 * middleware and is guaranteed present in every handler that runs after it (the
 * allowlist fails closed before any handler when resolution fails).
 *
 * `tgRole` is always "owner" here: the owner bot gates SOLELY on the env
 * allowlist (ALLOWED_TELEGRAM_IDS), so every sender that reaches a handler is,
 * by construction, an owner/dispatcher. Drivers do NOT run on this bot at all —
 * the driver surface is the dedicated driver bot (@drivercopilot_bot,
 * src/lib/telegram/driver-bot.ts), which authorizes on the TelegramUser table
 * and never touches this flavor. The field is retained as an explicit,
 * test-asserted invariant (owner-bot senders are always owner-role), not as a
 * branch point — no owner handler reads it.
 */
export type TgRole = "owner" | "driver";
export type OrgContext = Context & {
  orgId: string;
  tgRole: TgRole;
};

/**
 * Resolve the org for an inbound Telegram sender id.
 *
 * Returns the mapped orgId, or LEGACY_ORG_ID when no TelegramUser row exists
 * yet (the pre-P5 single owner). Returns null only when telegramId is absent.
 * The allowlist gate (ALLOWED_TELEGRAM_IDS) still authorizes the human; this
 * only decides WHICH tenant an authorized human acts on.
 */
export async function resolveOrg(telegramId: number | undefined): Promise<string | null> {
  if (telegramId === undefined) return null;
  const mapping = await prisma.telegramUser.findUnique({
    where: { telegramId: String(telegramId) },
    select: { orgId: true },
  });
  // No explicit mapping → fall back to the legacy default org so the existing
  // single carrier (seeded before TelegramUser was populated) is unaffected.
  // Once a carrier has a TelegramUser row, that mapping wins.
  return mapping?.orgId ?? LEGACY_ORG_ID;
}
