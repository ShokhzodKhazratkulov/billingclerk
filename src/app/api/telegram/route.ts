/**
 * Telegram webhook entry point. Replaces the Python run_polling loop: Telegram
 * POSTs each update here. We verify the native secret token (set via
 * setWebhook), dispatch to grammY, and ALWAYS return 200 so Telegram never
 * retries (a retry would re-ingest the same document → duplicate load).
 *
 * The secret token authenticates *Telegram* (only it knows the value). The
 * ALLOWED_TELEGRAM_IDS allowlist (grammY middleware) authorizes *the human*.
 */
import { NextRequest, NextResponse } from "next/server";
import { ensureBot } from "@/lib/telegram/bot";
import { captureError } from "@/lib/observe";
import { safeEqual } from "@/lib/timing-safe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Inline pasted-text ingestion (handleText → ingestDocument, "text/plain") now
// runs a document PARSE inside this webhook — grammY's handleUpdate is awaited
// before we return 200, so a handler's duration IS this function's duration.
// The text/plain parse uses the pinned Gemini model through OpenRouter.
// Every model call is bounded by the shared OpenRouter transport, so the
// chain remains inside this budget. The platform default (10s Hobby / 15s otherwise) would
// KILL a slow-but-legitimate parse mid-flight and the pasted load would silently
// never land. 60s covers the bounded worst case with headroom while staying well
// under the Pro ceiling. Telegram itself does not retry: the route ALWAYS returns
// 200 (below), so even a parse that outruns this budget cannot cause a re-ingest.
export const maxDuration = 60;

export async function POST(request: NextRequest): Promise<Response> {
  // Verify the native Telegram secret token.
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret) {
    console.error("TELEGRAM_WEBHOOK_SECRET unset — refusing webhook.");
    return NextResponse.json({ error: "Not configured" }, { status: 500 });
  }
  const got = request.headers.get("x-telegram-bot-api-secret-token");
  if (!safeEqual(got, secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    // Build+init INSIDE the try: a failure must not yield a non-2xx, or Telegram
    // retries the update and we re-ingest the document (duplicate load).
    const bot = await ensureBot();
    const update = await request.json();
    await bot.handleUpdate(update);
  } catch (e) {
    // Log + capture, but still return 200. Trade-off: a true init failure
    // silently drops this one update (no retry) — acceptable vs. the
    // duplicate-ingest a 500 would cause. Init is self-healing so the next
    // update recovers. This error path previously vanished into Vercel logs
    // (the cause of a ~2h debug); captureError now surfaces it to Sentry.
    captureError(e, { scope: "telegram.webhook" });
  }
  return new Response(null, { status: 200 });
}
