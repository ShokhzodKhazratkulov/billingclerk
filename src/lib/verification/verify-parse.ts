/**
 * v1.2 local parse verification — the orchestrator.
 *
 * verifyParsedClaims answers, at INGEST time: do the
 * gross / VIN the parser CLAIMED it extracted literally appear in the document's OWN
 * locally readable characters? It routes by mime to a source-owned text layer, then runs the pure token
 * matcher over that text:
 *   text/plain      → the utf8 bytes themselves (the pasted/typed path)
 *   application/pdf → embedded text when present; scanned PDFs remain AI-unverified
 *   image/*         → AI-unverified (the parsing model cannot corroborate itself)
 *
 * The result is a Document.verification JSON snapshot (see VerificationSnapshot). A
 * null field means "could not independently check". `reviewRequired` distinguishes an
 * ordinary unsupported source from an image/scanned PDF whose only possible verifier
 * would be the same AI family that produced the claim. The wiring keeps those AI-only
 * sources in human review; repeating a model's own mistake is never confirmation.
 *
 * TOTAL: never throws. Any reader failure yields an all-null snapshot (method null),
 * so a verification hiccup can never block or fail an ingest (same best-effort posture
 * as storage).
 */
import { countVinOccurrences, findGross, findVin } from "@/lib/verification/token-match";
import { readPdfText } from "@/lib/verification/read-pdf-text";
import { normalizeVin } from "@/lib/p6/vehicle-contract";

/** How the document's text was obtained (or null when it couldn't be). */
export type VerificationMethod = "paste-text" | "pdf-text" | "image-ocr";

/**
 * The Document.verification JSONB snapshot. Every boolean field is TRI-STATE:
 *   true  → the claim's printed form was found in the readable text
 *   false → searched readable text, the claim was ABSENT (the only failure)
 *   null  → could not check (no text/thin text/reader unavailable) — never a failure
 * `method` records which text source was used (null when none could be read).
 * `checkedAt` is the ISO instant the check ran.
 */
export interface VerificationSnapshot {
  grossConfirmed: boolean | null;
  vinConfirmed: boolean | null;
  vinResults?: Array<{ position: number; rawVin: string | null; confirmed: boolean | null }>;
  method: VerificationMethod | null;
  reviewRequired: boolean;
  reviewReason: "AI_SELF_CORROBORATION" | null;
  checkedAt: string;
}

/** The parse claims to verify — integer CENTS for gross (money.ts's unit) + the raw
 *  VIN string. Either may be null (the parse extracted nothing usable there). */
export interface ParsedClaims {
  grossCents: number | null;
  vin: string | null;
  vins?: Array<string | null>;
  declaredVehicleCount?: number | null;
  vehicleDetailCount?: number;
}

export interface VerifyParsedClaimsInput {
  bytes: Buffer;
  mime: string;
  claims: ParsedClaims;
}

/** One page of a multi-page ingest (a Telegram album — a rate-con photographed as
 *  2-4 photos). Each page reads independently; their texts are concatenated before
 *  the ONE parse's claims are matched (a rate/VIN can be printed on any page). */
export interface VerifyPage {
  bytes: Buffer;
  mime: string;
}

export interface VerifyParsedClaimsAlbumInput {
  pages: VerifyPage[];
  claims: ParsedClaims;
}

/** An all-null snapshot for `method` — "we could not read this document at all". */
function unreadable(
  method: VerificationMethod | null,
  claims?: ParsedClaims,
  reviewRequired = false
): VerificationSnapshot {
  return {
    grossConfirmed: null,
    vinConfirmed: null,
    ...(claims?.vins
      ? { vinResults: claims.vins.map((rawVin, index) => ({ position: index + 1, rawVin, confirmed: null })) }
      : {}),
    method,
    reviewRequired,
    reviewReason: reviewRequired ? "AI_SELF_CORROBORATION" : null,
    checkedAt: new Date().toISOString(),
  };
}

/** One decision shared by every ingest surface. Historical snapshots omit the new
 * flag and retain their prior explicit-mismatch behavior. */
export function verificationRequiresReview(snapshot: VerificationSnapshot | null): boolean {
  return snapshot != null && (
    snapshot.reviewRequired === true ||
    snapshot.grossConfirmed === false ||
    snapshot.vinConfirmed === false
  );
}

function verifyVinCollection(
  text: string,
  claims: ParsedClaims
): Pick<VerificationSnapshot, "vinConfirmed" | "vinResults"> {
  if (!claims.vins) return { vinConfirmed: findVin(text, claims.vin) };

  const occurrences = new Map<string, number | null>();
  const seen = new Map<string, number>();
  const vinResults = claims.vins.map((rawVin, index) => {
    const normalized = normalizeVin(rawVin);
    if (!normalized) return { position: index + 1, rawVin, confirmed: null };
    if (!occurrences.has(normalized)) {
      occurrences.set(normalized, countVinOccurrences(text, normalized));
    }
    const ordinal = (seen.get(normalized) ?? 0) + 1;
    seen.set(normalized, ordinal);
    const count = occurrences.get(normalized);
    return {
      position: index + 1,
      rawVin,
      confirmed: count == null ? null : count >= ordinal,
    };
  });

  const detailCount = claims.vehicleDetailCount ?? claims.vins.length;
  const declared = claims.declaredVehicleCount;
  const contradiction = declared != null && declared < detailCount;
  const unresolvedCount = declared != null && declared > detailCount;
  const vinConfirmed = contradiction || vinResults.some((result) => result.confirmed === false)
    ? false
    : unresolvedCount || vinResults.length === 0 || vinResults.some((result) => result.confirmed == null)
      ? null
      : true;
  return { vinConfirmed, vinResults };
}

/**
 * Resolve the document's readable text + the method used, by mime. Returns null text
 * when the document could not be read (provider unavailable, unknown mime). Never
 * throws — each reader is itself total, and an unknown mime is simply unreadable.
 */
async function readText(bytes: Buffer, mime: string): Promise<{
  text: string | null;
  method: VerificationMethod | null;
  reviewRequired: boolean;
}> {
  const m = (mime || "").toLowerCase();
  if (m === "text/plain" || m === "text/csv") {
    // The pasted/typed path: the bytes ARE the text. utf8-decode and judge directly.
    return { text: bytes.toString("utf-8"), method: "paste-text", reviewRequired: false };
  }
  if (m === "application/pdf") {
    const embedded = await readPdfText(bytes);
    return embedded != null
      ? { text: embedded, method: "pdf-text", reviewRequired: false }
      : { text: null, method: "image-ocr", reviewRequired: true };
  }
  if (m.startsWith("image/")) {
    return { text: null, method: "image-ocr", reviewRequired: true };
  }
  // Unknown mime — nothing to read.
  return { text: null, method: null, reviewRequired: false };
}

/**
 * Verify the parser's claims against the document's own text. Best-effort + total:
 * on any reader error the whole thing collapses to an all-null snapshot (method null),
 * so a verification failure is indistinguishable from "couldn't check" and NEVER blocks
 * ingest. When text WAS read, each claim is judged independently by the pure matcher
 * (a null claim, or a null matcher result, stays null — under-flag).
 */
export async function verifyParsedClaims(input: VerifyParsedClaimsInput): Promise<VerificationSnapshot> {
  try {
    const { text, method, reviewRequired } = await readText(input.bytes, input.mime);
    if (text == null) {
      // Could not read the document (provider unavailable / unknown mime). Both
      // claims unknown; method still records WHICH path we attempted (or null).
      return unreadable(method, input.claims, reviewRequired);
    }
    const vin = verifyVinCollection(text, input.claims);
    return {
      grossConfirmed: findGross(text, input.claims.grossCents),
      ...vin,
      method,
      reviewRequired: false,
      reviewReason: null,
      checkedAt: new Date().toISOString(),
    };
  } catch {
    // Defensive: the readers are total, but never let a stray throw escape into an
    // ingest path. All-null, method unknown.
    return unreadable(null, input.claims);
  }
}

/**
 * Verify ONE parse's claims against a MULTI-PAGE document (a Telegram album). Reads
 * every page's text and CONCATENATES it before matching, because the album is ONE
 * semantic document parsed into ONE object, and its rate/VIN can be printed on any
 * page. Best-effort + total (same posture as verifyParsedClaims):
 *   - no page yields readable text → all-null snapshot (method = the first page's
 *     attempted method, so a scanned-photo album records "image-ocr" attempted)
 *   - ANY page yields text → the claims are matched against the concatenation
 * Provider failure leaves a photo album unreadable → all-null rather than a false claim.
 */
export async function verifyParsedClaimsAlbum(input: VerifyParsedClaimsAlbumInput): Promise<VerificationSnapshot> {
  try {
    if (input.pages.length === 0) return unreadable(null, input.claims);
    const parts: string[] = [];
    let firstMethod: VerificationMethod | null = null;
    let reviewRequired = false;
    for (const page of input.pages) {
      const pageRead = await readText(page.bytes, page.mime);
      const { text, method } = pageRead;
      if (firstMethod == null) firstMethod = method;
      reviewRequired ||= pageRead.reviewRequired;
      if (text != null) parts.push(text);
    }
    if (parts.length === 0) {
      // No page was readable (e.g. every photo hit the OCR stub) → unknown, never false.
      return unreadable(firstMethod, input.claims, reviewRequired);
    }
    const merged = parts.join("\n");
    const vin = verifyVinCollection(merged, input.claims);
    return {
      grossConfirmed: findGross(merged, input.claims.grossCents),
      ...vin,
      method: firstMethod,
      reviewRequired,
      reviewReason: reviewRequired ? "AI_SELF_CORROBORATION" : null,
      checkedAt: new Date().toISOString(),
    };
  } catch {
    return unreadable(null, input.claims);
  }
}
