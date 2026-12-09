/**
 * v1.2 local parse verification — PDF text-layer extraction (unpdf).
 *
 * unpdf ships a serverless-optimized pdf.js build (pure JS, no native deps — its only
 * peer, @napi-rs/canvas, is OPTIONAL and used solely for image RENDERING, which we
 * never do). extractText reads the DIGITAL text layer of a PDF — the characters the
 * generating software embedded. This is a COST-FREE, in-process read; it does NOT OCR.
 *
 * A SCANNED PDF (a photo wrapped in a PDF container) has NO text layer — extractText
 * returns empty/near-empty. That is NOT a failure: we return null ("could not judge"),
 * and verify-parse routes such a case exactly like the image path (unverified, never
 * false). Only a PDF whose text layer actually carries the document's characters yields
 * a non-null string the token matcher can judge.
 *
 * TOTAL: never throws. A corrupt/encrypted/non-PDF buffer → null (caught).
 */
import { extractText, getDocumentProxy } from "unpdf";
import { MIN_JUDGEABLE_CHARS } from "@/lib/verification/token-match";

/** Read only the declared PDF page count. Null is conservative: callers that
 * need completeness proof must keep the source in human review. */
export async function readPdfPageCount(bytes: Buffer): Promise<number | null> {
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    return Number.isSafeInteger(pdf.numPages) && pdf.numPages > 0
      ? pdf.numPages
      : null;
  } catch {
    return null;
  }
}

/**
 * Extract a PDF buffer's embedded text layer, or null when there is no usable one
 * (scanned/image-only PDF, encrypted, corrupt, or a parse error). The returned string
 * is the concatenation of every page's text. A near-empty layer (under
 * MIN_JUDGEABLE_CHARS after trim) is treated as ABSENT → null, so a scanned PDF whose
 * container yields a stray character or two never fools the matcher into a false judge.
 */
export async function readPdfText(bytes: Buffer): Promise<string | null> {
  try {
    // getDocumentProxy accepts a Uint8Array; a Node Buffer IS one. mergePages joins
    // every page's text into one string (page boundaries don't matter for substring
    // matching, and a rate/VIN can wrap across a page break in multi-page ratecons).
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    // mergePages:true → `text` is a single joined string (per-page it'd be string[]).
    const { text } = await extractText(pdf, { mergePages: true });
    const trimmed = (typeof text === "string" ? text : "").trim();
    // Empty/near-empty text layer = a scanned (image-only) PDF → not judgeable.
    return trimmed.length >= MIN_JUDGEABLE_CHARS ? trimmed : null;
  } catch {
    // Corrupt / encrypted / not-a-PDF / pdf.js internal error → cannot judge, never throw.
    return null;
  }
}
