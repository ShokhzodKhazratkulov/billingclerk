import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * ADVERSARIAL SKEPTIC — unified OpenRouter/Gemini OCR wiring. A permanent suite member:
 * fixes verdict): the fix pass landed all three findings, and the defect-proving assertions were
 * INVERTED into regression guards. Attacks the money guard (can an OCR draft escape the
 * unconditional amountUnverified cap?), the logo filter (collection-first: does a REAL large
 * inline-pasted payment screenshot get dropped?), transcription robustness,
 * one-provider wiring, and adapter-invariant drift.
 *
 * FIX-PASS LEDGER (what each block now pins):
 *  - B1 [was MAJOR]: isOcrWorthyImage is SIZE-FLOOR-FIRST — a ≥15KB image is OCR-worthy regardless
 *    of inline/cid/filename (an inline-PASTED screenshot carries logo flags). Assertions inverted.
 *  - C2: only the pinned OpenRouter/Gemini boundary may receive scanned bytes.
 *  - A1 [was FRAGILITY]: the OCR cap now rides rawExtractForce (merged LAST in intake-drafts) —
 *    structurally unclobberable; A4 additionally pins that no adapter emits the key at all.
 *
 * Each test EXECUTES its reproduction — no unrun claims. [PIN] = locks correct behavior.
 */
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const openRouterStructuredJson = vi.fn();
const readPdfPageCount = vi.fn();
vi.mock("@/lib/ai/openrouter-core", () => ({
  OPENROUTER_DOCUMENT_MODEL: "google/gemini-3-flash-preview",
  openRouterStructuredJson: (...args: unknown[]) => openRouterStructuredJson(...args),
}));
vi.mock("@/lib/verification/read-pdf-text", () => ({
  readPdfPageCount: (...args: unknown[]) => readPdfPageCount(...args),
}));

import {
  ocrAttachmentToText,
  parseOcrBody,
} from "./ocr-extract";
import { isOcrWorthyImage } from "./gmail-message-intake";
import { readAmountUnverified } from "./run";
import { matchEvidence, type EvidenceForMatch, type LoadCandidate } from "./match";
import type { Attachment } from "mailparser";

const PDF = Buffer.from("fake-pdf-bytes");

beforeEach(() => {
  readPdfPageCount.mockReset();
  readPdfPageCount.mockResolvedValue(1);
  openRouterStructuredJson.mockReset();
  openRouterStructuredJson.mockResolvedValue({
    ok: true,
    data: { legible: true, documentType: null, pages: [{ index: 0, text: "x" }] },
    provenance: {
      provider: "openrouter",
      model: "google/gemini-3-flash-preview",
      requestId: "req-1",
      promptTokens: 1,
      completionTokens: 1,
    },
  });
});
afterEach(() => {
  vi.clearAllMocks();
});

/** Build a mailparser Attachment with sensible defaults; override any field. */
function att(over: Partial<Attachment>): Attachment {
  return {
    type: "attachment",
    content: Buffer.alloc(200 * 1024), // 200KB by default (well above the logo floor)
    contentType: "image/png",
    contentDisposition: "attachment",
    filename: "receipt.png",
    headers: new Map() as never,
    related: false,
    ...over,
  } as Attachment;
}

// ── B. THE LOGO FILTER — collection-first ────────────────────────────────────────────────────

describe("B1 [FIXED → REGRESSION GUARD] a LARGE inline-pasted payment screenshot IS OCR-worthy", () => {
  // Brokers paste payment confirmations INLINE into Gmail compose. Gmail encodes a pasted image as
  // an inline part: contentDisposition="inline", a cid set, related=true, and NO filename (or a
  // generated one) — the SAME flags a signature logo carries. The original PR-8 gate skipped
  // inline/cid/no-filename images UNCONDITIONALLY, dropping a 200KB REAL screenshot before OCR
  // (a collection-first regression vs the PR-6 base, which collected EVERY image). FIX: the filter
  // is SIZE-FLOOR-FIRST — ≥15KB is OCR-worthy regardless of encoding flags; only sub-floor images
  // (the 2–5KB logo/pixel class) are skipped. These two assertions are the permanent guard.
  it("a 200KB inline/cid/no-filename PNG IS OCR-worthy (inline paste ≠ logo when large)", () => {
    const inlineScreenshot = att({
      contentDisposition: "inline",
      cid: "ii_abc123@mail.gmail.com",
      related: true,
      filename: undefined, // pasted screenshots often carry no real filename
      content: Buffer.alloc(200 * 1024),
    });
    const worthy = isOcrWorthyImage(inlineScreenshot);
    console.log("[B1] 200KB inline-pasted screenshot isOcrWorthyImage =", worthy);
    // COLLECTION-FIRST: a large image is real content whatever its disposition/cid/filename say.
    expect(worthy).toBe(true);
  });

  it("a NAMED inline screenshot (filename + 200KB) IS OCR-worthy (inline alone never skips)", () => {
    const named = att({
      contentDisposition: "inline",
      cid: "ii_def@mail.gmail.com",
      related: true,
      filename: "payment-confirmation.png", // has a filename, big, but inline
      content: Buffer.alloc(200 * 1024),
    });
    console.log("[B1] named 200KB inline screenshot worthy =", isOcrWorthyImage(named));
    expect(isOcrWorthyImage(named)).toBe(true); // size floor decides; inline flags don't
  });

  it("[PIN] a proper disposition=attachment 200KB PNG with a filename IS OCR-worthy", () => {
    expect(isOcrWorthyImage(att({}))).toBe(true);
  });

  it("[PIN] a 2KB signature logo (cid inline) is correctly skipped", () => {
    expect(
      isOcrWorthyImage(
        att({ contentDisposition: "inline", cid: "logo@x", related: true, filename: undefined, content: Buffer.alloc(2048) })
      )
    ).toBe(false);
  });

  it("[PIN] a proper attachment UNDER the 15KB floor is skipped (size floor)", () => {
    expect(isOcrWorthyImage(att({ content: Buffer.alloc(14 * 1024) }))).toBe(false);
  });
});

describe("B2 filename-only octet-stream .png (wrong mime) — is it consistent?", () => {
  // A .png with contentType application/octet-stream. isOcrWorthyImage does NOT check mime (the
  // caller's extractBlobs branch matched on name.endsWith('.png')), so the gate passes it. This
  // pins that a mislabeled-but-named proper attachment is still OCR-worthy (no false logo-skip).
  it("[PIN] octet-stream .png as a proper attachment is OCR-worthy (name-based candidacy upstream)", () => {
    const a = att({ contentType: "application/octet-stream", filename: "receipt.png", content: Buffer.alloc(50 * 1024) });
    expect(isOcrWorthyImage(a)).toBe(true);
  });
});

// ── C. OCR-EXTRACT ROBUSTNESS ────────────────────────────────────────────────────────────────

describe("C2 one-provider boundary", () => {
  it("routes scanned bytes only through the pinned OpenRouter document call", async () => {
    await expect(ocrAttachmentToText(PDF, "application/pdf")).resolves.toBe("x");
    expect(openRouterStructuredJson).toHaveBeenCalledTimes(1);
    expect(openRouterStructuredJson.mock.calls[0][0]).toMatchObject({
      schemaName: "haulspan_document_transcription",
      parts: [{
        base64: PDF.toString("base64"),
        mimeType: "application/pdf",
        filename: "document.pdf",
      }],
    });
  });
});

describe("C1/C3 parseOcrBody + data-URL edge cases", () => {
  it("[PIN] pages present but all text non-string → null (no fabricated empty string)", () => {
    expect(parseOcrBody({ legible: true, pages: [{ index: 0, text: null }] })).toBeNull();
  });
  it("[PIN] an empty page contributes nothing → null when it is the only page", () => {
    expect(parseOcrBody({ legible: true, pages: [{ index: 0, text: "" }] })).toBeNull();
  });
  it("[PIN] the 200k cap can truncate mid-amount, but the amountUnverified cap makes booking moot", async () => {
    // A truncated verbatim like "$1,234,5" could ground a wrong amount IF the amount could book —
    // but every OCR draft is stamped amountUnverified, so a truncated blob can never auto-book.
    const huge = "x".repeat(199_995) + "$1,234,567.00"; // amount straddles the 200k boundary
    const out = parseOcrBody({ legible: true, pages: [{ index: 0, text: huge }] });
    expect(out).toEqual({
      text: huge.slice(0, 200_000),
      incomplete: true,
    });
  });
  it("[PIN] image/jpg reaches the one transport as a document part", async () => {
    await ocrAttachmentToText(Buffer.from("jpgbytes"), "image/jpg");
    expect(openRouterStructuredJson.mock.calls[0][0]).toMatchObject({
      parts: [{ mimeType: "image/jpg" }],
    });
  });
});

describe("C4 fail-soft law — every failure path returns null, never throws", () => {
  it("[PIN] a provider timeout → null", async () => {
    openRouterStructuredJson.mockResolvedValue({ ok: false, reason: "timeout" });
    await expect(ocrAttachmentToText(PDF, "application/pdf")).resolves.toBeNull();
  });
});

// ── A. THE MONEY GUARD — can an OCR draft escape the cap? ─────────────────────────────────────

const load: LoadCandidate = {
  financialsId: "f1",
  loadNumber: "42",
  vin: null,
  customerId: "c1",
  customerName: "Broker",
  grossRateCents: 120000,
  invoiceStatus: "Delivered",
  paidDate: null,
  quickPayFeePercent: null,
};

function ev(over: Partial<EvidenceForMatch>): EvidenceForMatch {
  return {
    evidenceId: "e1",
    payerLabel: "Broker",
    customerId: "c1",
    claimedRef: "42",
    normalizedRef: "42",
    amountCents: 120000,
    amountUnverified: false,
    injectionSuspicious: false,
    emailAuthDowngrade: false,
    ...over,
  };
}

describe("A1 [FIXED → REGRESSION GUARD] the OCR cap rides rawExtractForce — merged LAST, unclobberable", () => {
  // ORIGINAL FRAGILITY: Gmail intake rode the cap on rawExtractStamp, and intake-drafts merged
  // { ...stamp, ...d.rawExtract } — DRAFT KEYS WIN — so the guard depended ENTIRELY on no extractor
  // ever emitting amountUnverified:false. FIX: the cap now rides rawExtractForce and intake-drafts
  // merges { ...stamp, ...d.rawExtract, ...force } — the force wins over any draft key. The first
  // test documents the OLD escape hatch (raw two-way spread — kept as the WHY); the second pins the
  // production three-way shape closing it. intake-drafts.test.ts proves the same through the real
  // insert path; A4 below additionally pins that no adapter emits the key at all.
  it("[WHY THE FORCE EXISTS] a raw draft-keys-win spread IS clobbered by amountUnverified:false", () => {
    const stamp = { amountUnverified: true, ocrModel: "m" };
    const draftRaw = { amountUnverified: false }; // hypothetical rogue adapter
    const merged = { ...stamp, ...draftRaw }; // the OLD (PR-7-style) two-way merge
    console.log("[A1] clobbered merged =", JSON.stringify(merged));
    expect(readAmountUnverified(merged as never)).toBe(false); // the escape the force closes
  });
  it("[PIN] the PRODUCTION three-way merge (stamp → draft → force) defeats the rogue key", () => {
    const stamp = { emailAuth: { downgrade: false } };
    const draftRaw = { amountUnverified: false, statedTotalCents: 120000 }; // rogue + real fields
    const force = { amountUnverified: true, ocrModel: "google/gemini-3-flash-preview" };
    const merged = { ...stamp, ...draftRaw, ...force }; // intake-drafts' exact PR-8 shape
    console.log("[A1] force merged =", JSON.stringify(merged));
    expect(readAmountUnverified(merged as never)).toBe(true); // force won — cap holds
    expect((merged as { statedTotalCents?: number }).statedTotalCents).toBe(120000); // draft data intact
  });
  it("[PIN] a normal OCR draft (no own amountUnverified) → merged reads back true", () => {
    const merged = { ...{ emailAuth: { downgrade: false } }, ...{ statedTotalCents: 120000 }, ...{ amountUnverified: true, ocrModel: "google/gemini-3-flash-preview" } };
    expect(readAmountUnverified(merged as never)).toBe(true);
  });
});

describe("A4 [INVARIANT] no adapter source may reference the amountUnverified key", () => {
  // Defense-in-depth behind the force merge: the amountUnverified verdict belongs to the GUARDS
  // (applyAmountGuards / the OCR force / vision's double-read) — never to a per-payer adapter. An
  // adapter that started emitting the key (e.g. a "confidence" field mapped onto it) would be
  // relying on merge-order subtleties for money semantics. STATIC SCAN (stronger than fixture
  // replay — covers every adapter and every code path regardless of test inputs): no file under
  // adapters/ may contain the literal key.
  it("static scan: zero occurrences of 'amountUnverified' under src/lib/recon-agent/adapters/", () => {
    const dir = join(process.cwd(), "src", "lib", "recon-agent", "adapters");
    const files = (readdirSync(dir, { recursive: true }) as string[])
      .filter((f) => typeof f === "string" && f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0); // the dir is real and populated (scan not vacuous)
    const offenders = files.filter((f) => readFileSync(join(dir, f), "utf-8").includes("amountUnverified"));
    console.log(`[A4] scanned ${files.length} adapter file(s); offenders =`, offenders);
    expect(offenders).toEqual([]);
  });
});

describe("A2/A3 [MONEY] round-trip: OCR-flagged evidence → match caps at ambiguous (both paths)", () => {
  it("[PIN] amountUnverified:true → matchEvidence outcome 'ambiguous' (never exact)", () => {
    const r = matchEvidence(ev({ amountUnverified: true }), [load]);
    console.log("[A3] OCR-flagged outcome =", r.outcome);
    expect(r.outcome).toBe("ambiguous");
    // control: same evidence WITHOUT the flag would book exact.
    expect(matchEvidence(ev({}), [load]).outcome).toBe("exact");
  });
  it("[PIN] a truncated/garbage OCR amount still caps (the 200k-truncation booking concern is moot)", () => {
    // Even if OCR fabricated $9,999,999.99, the unconditional flag caps it at ambiguous.
    const r = matchEvidence(ev({ amountUnverified: true, amountCents: 999999999 }), [load]);
    expect(r.outcome).toBe("ambiguous");
  });
});
