import crypto from "crypto";

/**
 * Constant-time string comparison for secrets (cron keys, webhook tokens).
 * A plain `===` short-circuits on the first differing byte, leaking the length
 * of the matching prefix via timing — enough to brute-force a secret byte by
 * byte. timingSafeEqual always compares the full length. Same pattern already
 * used in src/lib/qbo/oauth-state.ts:29; this centralizes it.
 *
 * Returns false (never throws) on null/undefined/length-mismatch so callers can
 * use it directly in a boolean guard and fail closed.
 */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  // timingSafeEqual requires equal lengths; an unequal length is itself a
  // mismatch. Compare a fixed-size digest of each so we stay constant-time even
  // on a length difference (don't early-return on a.length !== b.length, which
  // would itself leak length).
  const ah = crypto.createHash("sha256").update(ab).digest();
  const bh = crypto.createHash("sha256").update(bb).digest();
  return crypto.timingSafeEqual(ah, bh);
}

/** True if `Authorization: Bearer <secret>` matches, constant-time. */
export function bearerMatches(header: string | null | undefined, secret: string | null | undefined): boolean {
  if (!header || !secret) return false;
  const prefix = "Bearer ";
  if (!header.startsWith(prefix)) return false;
  return safeEqual(header.slice(prefix.length), secret);
}
