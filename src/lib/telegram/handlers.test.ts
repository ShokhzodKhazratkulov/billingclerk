import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * handleText routing: the STRICT document gate splits pasted text between the
 * inline document-ingest path (a clear rate-con) and the intent engine (a
 * command). This test asserts the split + that claimUpdate/rate-limit behavior
 * is unchanged for both branches, and that a duplicate paste replies "already in
 * the Ledger" (P2002).
 *
 * Everything handleText imports is mocked: the point of interest is the ROUTING
 * (which downstream fn is called), not the downstream work (covered by
 * ingest.test.ts / intent tests). is-document-text.ts is REAL — its verdict is
 * what drives the branch, and it is exhaustively tested in its own file.
 */
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

// vi.fn<> gives a variadic call signature (the wrapper spread typechecks) —
// same pattern as ingest.test.ts. Wrappers defer the ref past the vi.mock hoist.
const extractIntent = vi.fn<(...a: unknown[]) => Promise<{ intent: string }>>(async () => ({ intent: "UNKNOWN" }));
vi.mock("@/lib/ai/intent", () => ({ extractIntent: (...a: unknown[]) => extractIntent(...a) }));

const executeIntent = vi.fn<(...a: unknown[]) => Promise<void>>(async () => {});
vi.mock("@/lib/telegram/intents", () => ({ executeIntent: (...a: unknown[]) => executeIntent(...a) }));

const claimUpdate = vi.fn<(...a: unknown[]) => Promise<boolean>>(async () => true);
vi.mock("@/lib/telegram/idempotency", () => ({ claimUpdate: (...a: unknown[]) => claimUpdate(...a) }));

const sendWorkingDraft = vi.fn<(...a: unknown[]) => Promise<void>>(async () => {});
vi.mock("@/lib/telegram/send", () => ({ sendWorkingDraft: (...a: unknown[]) => sendWorkingDraft(...a) }));

// ingestDocument comes from ingest.ts; MAX_FILE_BYTES is a const the module imports.
const ingestDocument = vi.fn<(...a: unknown[]) => Promise<{ loadId: string; needsReview: boolean }>>(
  async () => ({ loadId: "load1", needsReview: false })
);
vi.mock("@/lib/telegram/ingest", () => ({
  MAX_FILE_BYTES: 10 * 1024 * 1024,
  ingestDocument: (...a: unknown[]) => ingestDocument(...a),
}));

const checkRateLimit = vi.fn<(...a: unknown[]) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: (...a: unknown[]) => checkRateLimit(...a) }));

vi.mock("@/lib/with-org", () => ({ withOrg: vi.fn() }));

// isUniqueViolation is REAL — we want the true P2002 classification.
import { handleText, handleVoice } from "./handlers";

/** A minimal OrgContext stand-in carrying only what handleText reads. */
function makeCtx(text: string, updateId = 100) {
  const reply = vi.fn(async () => {});
  const ctx = {
    message: { text },
    orgId: "org1",
    update: { update_id: updateId },
    reply,
  };
  // handleText's signature is (ctx: OrgContext) — cast the minimal stub.
  return ctx as unknown as Parameters<typeof handleText>[0] & { reply: typeof reply };
}

function makeVoiceCtx(updateId = 101) {
  const reply = vi.fn(async () => {});
  const ctx = {
    message: { voice: { file_id: "voice-1", file_size: 512, mime_type: "audio/ogg" } },
    orgId: "org1",
    update: { update_id: updateId },
    reply,
  };
  return ctx as unknown as Parameters<typeof handleVoice>[0] & { reply: typeof reply };
}

// A real pasted rate-con (fires the gate: money + VIN + keywords + ≥4 lines).
const RATECON_TEXT = `RATE CONFIRMATION - Load #RC-88213
Broker: Coyote Logistics
MC# 561234
Pickup: Chicago, IL 60601 on 2026-07-12
Delivery: Dallas, TX 75201
Vehicle: 2022 Freightliner Cascadia
VIN: 1FUJGLDR8CLBP1234
Miles: 925
Total Rate: $2,450.00
Payment Terms: Net 30`;

beforeEach(() => {
  vi.clearAllMocks();
  claimUpdate.mockResolvedValue(true);
  checkRateLimit.mockResolvedValue({ ok: true });
  ingestDocument.mockResolvedValue({ loadId: "load1", needsReview: false });
});

describe("handleVoice — honest unsupported capability", () => {
  it("does not upload audio or call a model and directs the user to text", async () => {
    const ctx = makeVoiceCtx();
    await handleVoice(ctx);

    expect(claimUpdate).toHaveBeenCalledWith("org1", 101);
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(extractIntent).not.toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith(
      "🎙️ Voice messages aren’t supported yet. Send the request as text and I’ll handle it."
    );
  });
});

describe("handleText — gate FIRES (pasted document → inline ingest)", () => {
  it("calls ingestDocument with the text bytes + text/plain, and NOT the intent engine", async () => {
    const ctx = makeCtx(RATECON_TEXT);
    await handleText(ctx);

    expect(ingestDocument).toHaveBeenCalledTimes(1);
    const [base64, buffer, mime, filename, source, orgId] = ingestDocument.mock.calls[0] as unknown[];
    // Bytes are the UTF-8 of the pasted text (base64 + Buffer both derived from it).
    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect((buffer as Buffer).toString("utf8")).toBe(RATECON_TEXT);
    expect(Buffer.from(base64 as string, "base64").toString("utf8")).toBe(RATECON_TEXT);
    expect(mime).toBe("text/plain");
    expect(filename).toMatch(/^pasted-\d{4}-\d{2}-\d{2}\.txt$/);
    expect(source).toBe("Telegram Paste (inline)");
    expect(orgId).toBe("org1");

    // Intent engine is NOT touched on the document branch.
    expect(extractIntent).not.toHaveBeenCalled();
    expect(executeIntent).not.toHaveBeenCalled();
  });

  it("replies with the worker's QUALIFIED success copy on a clean parse", async () => {
    const ctx = makeCtx(RATECON_TEXT);
    await handleText(ctx);
    expect(ctx.reply).toHaveBeenCalledWith("✅ Parsed and added to the Ledger!");
  });

  it("replies with the worker's needsReview copy when the extraction is uncertain", async () => {
    ingestDocument.mockResolvedValue({ loadId: "load1", needsReview: true });
    const ctx = makeCtx(RATECON_TEXT);
    await handleText(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(
      "⚠️ Added to the Ledger, but the extraction was UNCERTAIN (rate missing or unverified) — please review this load's numbers in the dashboard."
    );
  });

  it("duplicate paste (P2002) replies 'already in the Ledger' — not the error copy", async () => {
    // A raw P2002 the same way ingest surfaces a re-forwarded identical file.
    ingestDocument.mockRejectedValue({ code: "P2002", message: "Unique constraint failed" });
    const ctx = makeCtx(RATECON_TEXT);
    await handleText(ctx);
    expect(ctx.reply).toHaveBeenCalledWith("ℹ️ That load is already in the Ledger (duplicate) — skipped.");
  });

  it("a real ingest failure replies the legible fallback (still claimed + rate-limited)", async () => {
    ingestDocument.mockRejectedValue(new Error("gemini exploded"));
    const ctx = makeCtx(RATECON_TEXT);
    await handleText(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(
      "❌ Couldn't read that as a load. Ensure it's a clear Dispatch Sheet or Rate Con, or send it as a file."
    );
  });

  it("claims the update + checks the rate limit BEFORE ingesting (shared with the intent branch)", async () => {
    const ctx = makeCtx(RATECON_TEXT);
    await handleText(ctx);
    expect(claimUpdate).toHaveBeenCalledTimes(1);
    expect(checkRateLimit).toHaveBeenCalledWith("upload", "org1");
    expect(ingestDocument).toHaveBeenCalledTimes(1);
  });
});

describe("handleText — gate MISSES (command → intent engine, byte-identical to before)", () => {
  it("routes 'mark 1234 paid' to extractIntent + executeIntent, NOT ingestDocument", async () => {
    const ctx = makeCtx("mark 1234 paid");
    await handleText(ctx);
    expect(extractIntent).toHaveBeenCalledTimes(1);
    expect(extractIntent).toHaveBeenCalledWith("mark 1234 paid");
    expect(executeIntent).toHaveBeenCalledTimes(1);
    expect(ingestDocument).not.toHaveBeenCalled();
  });

  it("routes 'show overdue loads for this week' to the intent engine", async () => {
    const ctx = makeCtx("show overdue loads for this week");
    await handleText(ctx);
    expect(extractIntent).toHaveBeenCalledTimes(1);
    expect(ingestDocument).not.toHaveBeenCalled();
  });

  it("a command that names a dollar amount ('invoice 1234 for $500 please') stays intent, not ingest", async () => {
    const ctx = makeCtx("invoice 1234 for $500 please");
    await handleText(ctx);
    expect(extractIntent).toHaveBeenCalledTimes(1);
    expect(ingestDocument).not.toHaveBeenCalled();
  });
});

describe("handleText — claim + rate-limit behavior unchanged for BOTH branches", () => {
  it("a slash command replies unknown-command WITHOUT claiming, rate-limiting, or ingesting", async () => {
    const ctx = makeCtx("/overdu");
    await handleText(ctx);
    expect(ctx.reply).toHaveBeenCalledWith("🤔 Unknown command. Try /help for everything I can do.");
    expect(claimUpdate).not.toHaveBeenCalled();
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(ingestDocument).not.toHaveBeenCalled();
    expect(extractIntent).not.toHaveBeenCalled();
  });

  it("a dropped claim (replayed update) does nothing — neither branch runs", async () => {
    claimUpdate.mockResolvedValue(false);
    const ctx = makeCtx(RATECON_TEXT);
    await handleText(ctx);
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(ingestDocument).not.toHaveBeenCalled();
    expect(extractIntent).not.toHaveBeenCalled();
    expect(ctx.reply).not.toHaveBeenCalled();
  });

  it("a rate-limit denial stops the DOCUMENT branch before ingesting", async () => {
    checkRateLimit.mockResolvedValue({ ok: false });
    const ctx = makeCtx(RATECON_TEXT);
    await handleText(ctx);
    expect(ingestDocument).not.toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith("⏳ Too many requests at once — wait a minute and try again.");
  });

  it("a rate-limit denial stops the INTENT branch before extracting (unchanged)", async () => {
    checkRateLimit.mockResolvedValue({ ok: false });
    const ctx = makeCtx("mark 1234 paid");
    await handleText(ctx);
    expect(extractIntent).not.toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith("⏳ Too many requests at once — wait a minute and try again.");
  });
});
