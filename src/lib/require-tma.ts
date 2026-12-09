/**
 * Driver TMA (S2) — server-side auth gate for every /api/tma/* route.
 *
 * The Mini App has NO web session. Its identity is the Telegram `initData` string
 * passed in the `x-telegram-init-data` header on every request. This gate:
 *   1. Validates initData server-side (HMAC + freshness — parseAndValidateInitData).
 *      EVERY request re-validates; there is no session cache (compliance matrix).
 *      The TMA is hosted on a DEDICATED driver bot (@drivercopilot_bot), so the
 *      initData is signed by TELEGRAM_DRIVER_BOT_TOKEN — NOT the owner bot's
 *      TELEGRAM_BOT_TOKEN. There is deliberately NO fallback to the owner token:
 *      an unconfigured driver bot fails closed (503), it does not silently accept
 *      owner-signed initData.
 *   2. Resolves the sender to a TelegramUser row by telegramId. TelegramUser is
 *      RLS-EXEMPT (the tenant-identity map, read to RESOLVE the org before a GUC
 *      can be set — same chicken-and-egg as the bot's org-context), so this read
 *      runs on BARE prisma. There is NO LEGACY_ORG_ID fallback here — unlike the
 *      bot's owner resolution, a TMA caller with no row fails CLOSED (401).
 *   3. For a driver row, requires driverId non-null. A SetNull orphan (the linked
 *      Driver was deleted) is treated as UNLINKED → 401, never all-org access.
 *   4. Applies the 'tma' rate limit AFTER auth, keyed on telegramId.
 *
 * Returns a TmaContext, or a NextResponse to short-circuit — SAME shape as
 * requireOrgSession, so callers use the identical `instanceof NextResponse` guard.
 *
 * SECURITY / PRIVACY:
 *  - Uniform 401 on ANY auth failure (missing header, malformed, bad hash,
 *    expired, no row, orphaned driver). The failure reason NEVER leaks to the
 *    client — a forger must learn nothing about which check tripped.
 *  - The raw initData is NEVER logged (it carries the user object + hash). Only a
 *    genuinely UNEXPECTED error (a thrown exception, e.g. a DB blip) is captured,
 *    and even then without the raw string.
 *  - Org resolution comes ONLY from the TelegramUser row — fail closed.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import prisma from "@/lib/db";
import { captureError } from "@/lib/observe";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { parseAndValidateInitData } from "@/lib/telegram/init-data";

/** The resolved TMA caller. `role` is the TelegramUser union ("owner"|"driver").
 *  `driverId` is the linked Driver for a driver; NULL for an owner (owner is
 *  self-testing and gets all-access WITHIN their org — routes widen queries by
 *  dropping the driverId filter, never the orgId one). */
export interface TmaContext {
  orgId: string;
  role: "owner" | "driver";
  driverId: string | null;
  telegramId: string;
}

/** The one 401 — uniform body, no reason leak. */
function unauthorized(): NextResponse {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

/** 503 — the driver bot token isn't configured, so NO ONE can authenticate. This
 *  is a SERVER-config failure (distinct from a caller's bad initData 401): fail
 *  closed with a clear "not configured" signal, never fall back to the owner bot. */
function notConfigured(): NextResponse {
  return NextResponse.json({ error: "Driver app not configured" }, { status: 503 });
}

/**
 * A synthetic OrgSession-shaped actor for logAction from a TMA route (which has
 * no web user). userId is `tma:<telegramId>` so the audit trail attributes the
 * action to the specific Telegram account; email is empty (there is none); role
 * is the TMA caller's role. logAction only reads {orgId, userId, email, role}.
 */
export function tmaAuditActor(ctx: TmaContext): {
  userId: string;
  email: string;
  orgId: string;
  role: string;
} {
  return {
    userId: `tma:${ctx.telegramId}`,
    email: "",
    orgId: ctx.orgId,
    role: ctx.role,
  };
}

/**
 * Gate an /api/tma/* request. On success returns a TmaContext; on any failure
 * returns a NextResponse (401 uniform, or 429 if rate-limited after auth).
 */
export async function requireTma(request: NextRequest): Promise<TmaContext | NextResponse> {
  // The DRIVER bot's token signs the Mini App's initData (dedicated driver bot,
  // NOT the owner bot). No fallback to TELEGRAM_BOT_TOKEN — an unconfigured driver
  // app is a 503, never silently accepts owner-signed data. Checked BEFORE the
  // header so a misconfigured deploy is diagnosable regardless of what a caller
  // sends.
  const botToken = process.env.TELEGRAM_DRIVER_BOT_TOKEN;
  if (!botToken) return notConfigured();

  const raw = request.headers.get("x-telegram-init-data");
  if (!raw) return unauthorized();

  const validated = parseAndValidateInitData(raw, botToken);
  if (!validated.ok) return unauthorized();

  try {
    // TelegramUser is RLS-EXEMPT (tenant-identity map) → bare prisma read by the
    // @unique telegramId. This is what resolves WHICH tenant the caller acts on.
    const tgUser = await prisma.telegramUser.findUnique({
      where: { telegramId: validated.telegramId },
      select: { orgId: true, role: true, driverId: true },
    });
    // No mapping → this Telegram account isn't linked to any org. Fail closed.
    if (!tgUser) return unauthorized();

    const role = tgUser.role === "driver" ? "driver" : "owner";
    // A driver MUST have a live driverId. A SetNull orphan (driver deleted) keeps
    // role="driver" but driverId=null — treat as unlinked, never all-org access.
    if (role === "driver" && !tgUser.driverId) return unauthorized();

    // Rate limit AFTER auth (this is spend/abuse capacity, not the auth boundary),
    // keyed on the authenticated telegramId.
    const rl = await checkRateLimit("tma", validated.telegramId);
    if (!rl.ok) return rateLimitedResponse(rl);

    return {
      orgId: tgUser.orgId,
      role,
      // Owner: null (all-access within org). Driver: the verified non-null id.
      driverId: role === "driver" ? tgUser.driverId : null,
      telegramId: validated.telegramId,
    };
  } catch (error) {
    // Only an UNEXPECTED throw reaches here (DB blip). Never include the raw
    // initData in the capture. Still answer the uniform 401 to the client.
    captureError(error, { scope: "api.tma.auth", extra: { telegramId: validated.telegramId } });
    return unauthorized();
  }
}
