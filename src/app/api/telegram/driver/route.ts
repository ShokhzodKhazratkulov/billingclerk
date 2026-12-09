/**
 * Driver-bot webhook entry point (S1b). Telegram POSTs each @drivercopilot_bot
 * update here. A CLONE of the owner webhook (../route.ts):
 *  - verifies the native secret token (its OWN TELEGRAM_DRIVER_WEBHOOK_SECRET,
 *    distinct from the owner bot's TELEGRAM_WEBHOOK_SECRET, set via
 *    scripts/set-driver-webhook.ts) with a timing-safe compare,
 *  - dispatches to the driver grammY bot,
 *  - ALWAYS returns 200 so Telegram never retries (a retry would re-deliver the
 *    same update).
 *
 * Two bots → two independent webhook secrets: rotating or leaking one bot's
 * secret never compromises the other, and each bot's setWebhook is independent.
 *
 * The secret token authenticates *Telegram*. The driver bot's own surface
 * (driver-bot.ts) authorizes *the human* via the TelegramUser table (no env
 * allowlist). This nested route is already public in the proxy: proxy.ts
 * allowlists `startsWith("/api/telegram")`, which prefix-matches
 * `/api/telegram/driver` — no proxy edit needed (verified 2026-07-07).
 */
import { NextRequest, NextResponse } from "next/server";
import { ensureDriverBot } from "@/lib/telegram/driver-bot";
import { captureError } from "@/lib/observe";
import { safeEqual } from "@/lib/timing-safe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest): Promise<Response> {
  // Verify the driver bot's OWN native Telegram secret token (distinct from the
  // owner webhook's TELEGRAM_WEBHOOK_SECRET). Fail closed when unset.
  const secret = process.env.TELEGRAM_DRIVER_WEBHOOK_SECRET;
  if (!secret) {
    console.error("TELEGRAM_DRIVER_WEBHOOK_SECRET unset — refusing driver webhook.");
    return NextResponse.json({ error: "Not configured" }, { status: 500 });
  }
  const got = request.headers.get("x-telegram-bot-api-secret-token");
  if (!safeEqual(got, secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    // Build+init INSIDE the try: a failure must not yield a non-2xx, or Telegram
    // retries the update. Init is self-healing so the next update recovers.
    const bot = await ensureDriverBot();
    const update = await request.json();
    await bot.handleUpdate(update);
  } catch (e) {
    // Log + capture, but still return 200 (same trade-off as the owner webhook:
    // a dropped update beats a retry storm; a true init failure self-heals next
    // update).
    captureError(e, { scope: "api.telegram.driver" });
  }
  return new Response(null, { status: 200 });
}
