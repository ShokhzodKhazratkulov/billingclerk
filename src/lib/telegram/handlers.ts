/**
 * grammY message handlers — the bot's ingestion surface. Downloads the Telegram
 * file to an in-memory Buffer (no ./uploads disk — that watcher is gone), runs
 * the SHARED parse pipeline, and writes the load via Prisma using the SHARED
 * money + storage helpers. Ports handle_document / handle_voice / handle_text.
 */
import { extractIntent } from "@/lib/ai/intent";
import { executeIntent } from "@/lib/telegram/intents";
import { claimUpdate } from "@/lib/telegram/idempotency";
import { sendWorkingDraft } from "@/lib/telegram/send";
import { MAX_FILE_BYTES, ingestDocument } from "@/lib/telegram/ingest";
import { isDocumentLikeText } from "@/lib/telegram/is-document-text";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { checkRateLimit } from "@/lib/rate-limit";
import type { OrgContext } from "@/lib/telegram/org-context";
import { logAction, systemActor } from "@/lib/audit";
import { HAULSPAN_IDENTITY } from "@/brand/identity";

// Tenant is resolved per-update (P5) by the allowlist middleware and read from
// ctx.orgId — no hardcoded org. Handlers receive a flavored OrgContext.

// Bounds per-message token spend passed to extractIntent: Telegram text caps at
// 4096 chars, but no real dispatch instruction needs anywhere near that — 2000
// is far beyond any legitimate intent while still capping a pathological input.
const INTENT_TEXT_MAX = 2000;

export async function handleDocument(ctx: OrgContext): Promise<void> {
  try {
    const doc = ctx.message?.document;
    const photo = ctx.message?.photo?.at(-1); // largest size

    // Reject oversize files BEFORE enqueuing (Telegram gives us file_size).
    const declaredSize = doc?.file_size ?? photo?.file_size ?? 0;
    if (declaredSize > MAX_FILE_BYTES) {
      await ctx.reply("❌ File too large (Max 10MB).");
      return;
    }

    // Same org-level AI-spend bucket as the web upload route. Limit at the
    // ENQUEUE (not in the worker — a denied claimed job would just mark itself
    // Failed): the allowlist says WHO may send, this bounds HOW FAST. The doc
    // is dropped, not queued, so tell the sender to resend.
    const rl = await checkRateLimit("upload", ctx.orgId);
    if (!rl.ok) {
      await ctx.reply("⏳ Too many documents at once — wait a minute and resend this one.");
      return;
    }

    let fileId: string, mimeType: string, filename: string, kind: string;
    if (doc) {
      fileId = doc.file_id;
      mimeType = doc.mime_type ?? "application/octet-stream";
      filename = doc.file_name ?? "document";
      kind = "document";
    } else if (photo) {
      fileId = photo.file_id;
      mimeType = "image/jpeg";
      filename = `photo_${photo.file_unique_id}.jpg`;
      kind = "photo";
    } else {
      return;
    }

    // ENQUEUE, don't parse inline. The webhook acks instantly; the cron worker
    // (/api/cron/process-jobs) re-fetches the file and parses it. This keeps the
    // webhook fast (no model latency in the request) and gives a slow/failed
    // parse retries instead of a dropped update.
    const chatId = ctx.chat?.id?.toString();
    if (!chatId) return;
    // Telegram's update_id is the idempotency key: if Telegram re-delivers this
    // update (it retries when our 200 is slow to land), the @@unique constraint
    // makes the second create a no-op — one upload, one job, one load, never
    // doubled AR. P2002 = unique violation on a replay; swallow it quietly.
    const updateId = BigInt(ctx.update.update_id);
    // Telegram album grouping: a photographed rate-con sent as 2-4 photos arrives
    // as N separate updates, EACH carrying the SAME media_group_id (present only
    // on album members). Stash it so the worker groups the members into ONE parse
    // → ONE load instead of N phantom loads. A single (non-album) message has no
    // media_group_id → stored NULL → today's per-job single-load flow, unchanged.
    const mediaGroupId = ctx.message?.media_group_id ?? null;
    try {
      // IngestionJob is RLS-governed (P3) → write inside withOrg, scoped to the
      // tenant resolved for this sender (ctx.orgId, P5).
      await withOrg(ctx.orgId, async (tx) => {
        const job = await tx.ingestionJob.create({
          data: { orgId: ctx.orgId, updateId, fileId, chatId, kind, mimeType, filename, status: "Pending", mediaGroupId },
          select: { id: true },
        });
        await logAction(
          systemActor(ctx.orgId, "telegram", ctx.from?.id),
          {
            action: "ingestionJob.enqueue.telegram",
            entityType: "IngestionJob",
            entityId: job.id,
            changes: {
              after: {
                kind,
                status: "Pending",
                albumMember: mediaGroupId !== null,
              },
            },
            route: "telegram document upload",
          },
          tx
        );
      });
    } catch (e) {
      if (isUniqueViolation(e)) return; // duplicate delivery — already enqueued, do nothing
      throw e;
    }
    await ctx.reply(`📄 File received! Parsing in ${HAULSPAN_IDENTITY.webProductName} — I'll post the load shortly.`);
  } catch (e) {
    captureError(e, { scope: "telegram.handleDocument" });
    await ctx.reply("❌ Couldn't queue that file. Try again.");
  }
}

export async function handleVoice(ctx: OrgContext): Promise<void> {
  try {
    if (!ctx.message?.voice) return;
    // Claim before replying so Telegram redelivery cannot repeat the notice.
    if (!(await claimUpdate(ctx.orgId, ctx.update.update_id))) return;
    await ctx.reply(
      "🎙️ Voice messages aren’t supported yet. Send the request as text and I’ll handle it."
    );
  } catch (e) {
    captureError(e, { scope: "telegram.handleVoice" });
    await ctx.reply("❌ Couldn’t process that message. Please send the request as text.");
  }
}

export async function handleText(ctx: OrgContext): Promise<void> {
  try {
    const text = ctx.message?.text;
    if (!text) return;
    // A slash-command reaching here matched NO registered bot.command handler
    // (bot.ts routes known commands first) — a typo like /overdu. Don't
    // mis-parse it as an NL intent (and never burn an LLM call on it); point
    // at /help instead of the old silent drop, which read as a dead bot.
    if (text.startsWith("/")) {
      await ctx.reply("🤔 Unknown command. Try /help for everything I can do.");
      return;
    }

    // Idempotency: text intents run INLINE — same re-delivery risk as voice.
    // Claim before the paid extractIntent call; a replay is dropped silently.
    if (!(await claimUpdate(ctx.orgId, ctx.update.update_id))) return;

    // Same org-level AI-spend bucket as document intake —
    // extractIntent (or the inline document parse) below is a paid model call.
    const rl = await checkRateLimit("upload", ctx.orgId);
    if (!rl.ok) {
      await ctx.reply("⏳ Too many requests at once — wait a minute and try again.");
      return;
    }

    // Pasted-document parity (web /api/upload accepts text/plain): if this text is
    // CLEARLY a rate-con / dispatch sheet (STRICT gate — see is-document-text.ts),
    // ingest it as a document instead of routing to the intent engine, which fails
    // confused on a pasted document. The gate is strict BY DESIGN: a false positive
    // would mint a LOAD (a money write) from what was meant as a command, far worse
    // than the false-negative status quo (a confused intent reply). When the gate
    // does NOT fire, behavior below is byte-identical to before (intent engine).
    if (isDocumentLikeText(text)) {
      await ingestPastedText(ctx, text);
      return;
    }

    // Ephemeral "working…" draft while the intent call runs (1–2s of dead air
    // otherwise).
    await sendWorkingDraft(ctx);
    const intent = await extractIntent(text.slice(0, INTENT_TEXT_MAX));
    await executeIntent(ctx, intent);
  } catch (e) {
    captureError(e, { scope: "telegram.handleText" });
    await ctx.reply("❌ An error occurred.");
  }
}

/**
 * INLINE document ingestion for pasted text (the gate in handleText already
 * fired + already claimed the update + already passed the rate limit — do NOT
 * duplicate them here). The text is already in the message, so there is no
 * download and no queue: we run the SAME shared ingestDocument the cron worker
 * runs (parse → R2 → Load+Financials+Document[ratecon]+IngestionLog, contentHash
 * dedup), passing the UTF-8 bytes as a text/plain "document".
 *
 * Runs INLINE in the webhook — see the telegram route's maxDuration note. The
 * text/plain parse uses the pinned Gemini model through OpenRouter.
 * Each model call has the bounded timeout defined in parse-document.
 *
 * Reply copy MIRRORS the cron worker (process-jobs): the qualified/needsReview
 * split and the "already in the Ledger (duplicate)" line are copied from there
 * so the pasted-text surface reads identically to the file/photo surface.
 */
async function ingestPastedText(ctx: OrgContext, text: string): Promise<void> {
  // Ephemeral "working…" draft — the inline parse takes ~1s; mirror the intent
  // path's dead-air fill so the paste doesn't look ignored.
  await sendWorkingDraft(ctx);
  const buffer = Buffer.from(text, "utf8");
  const base64 = buffer.toString("base64");
  // pasted-<date>.txt: a stable, human-legible filename for the Document row +
  // R2 key (the exact bytes the dispatcher pasted, kind "ratecon" via the ingest
  // path stamp). Date only (not a timestamp) — a same-second re-paste still dedups
  // on contentHash, so the filename never needs to disambiguate.
  const filename = `pasted-${new Date().toISOString().slice(0, 10)}.txt`;
  try {
    const { needsReview } = await ingestDocument(
      base64,
      buffer,
      "text/plain",
      filename,
      "Telegram Paste (inline)",
      ctx.orgId
    );
    // Mirror the cron worker's single-document reply copy EXACTLY (process-jobs
    // route): qualified vs needsReview. A pasted rate-con with an absent/garbage
    // gross lands needsReview → the same "review this load's numbers" nudge, so a
    // $0 paste never reads as a clean load.
    await ctx.reply(
      needsReview
        ? "⚠️ Added to the Ledger, but the extraction was UNCERTAIN (rate missing or unverified) — please review this load's numbers in the dashboard."
        : "✅ Parsed and added to the Ledger!"
    );
  } catch (error) {
    // Duplicate paste (same rate-con text pasted twice) is NOT a failure — the
    // load already exists, deduped via @@unique([orgId, contentHash]) → P2002.
    // Reply the SAME "already in the Ledger" line the cron worker sends, and do
    // NOT fall through to the generic error (which would read as a lost paste).
    if (isUniqueViolation(error)) {
      await ctx.reply("ℹ️ That load is already in the Ledger (duplicate) — skipped.");
      return;
    }
    // A real parse/persist failure: surface it (the webhook still returns 200 —
    // the route owns that — so Telegram does not retry + re-ingest). captureError
    // gives the trace; the user gets a legible next step.
    captureError(error, { scope: "telegram.handleText.ingestPasted" });
    await ctx.reply("❌ Couldn't read that as a load. Ensure it's a clear Dispatch Sheet or Rate Con, or send it as a file.");
  }
}
