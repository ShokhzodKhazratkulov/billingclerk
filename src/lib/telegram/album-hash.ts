import { createHash } from "node:crypto";

/**
 * The dedup fingerprint for a Telegram ALBUM (a rate-con photographed as 2-4
 * photos, ingested as ONE Load). Derivation (LOCKED — the one place it lives):
 *
 *   albumContentHash = sha256( memberSha256s.sorted().join("\n") )
 *
 * i.e. SHA-256 of the member page hashes, sorted LEXICOGRAPHICALLY and joined by
 * a newline. Two properties this buys:
 *
 *   - DETERMINISTIC + ORDER-INDEPENDENT: album members arrive as N separate
 *     webhook updates whose ordering the worker can't guarantee. Sorting the
 *     per-page sha256s before hashing makes the album hash the SAME regardless of
 *     the order the pages were downloaded/claimed — so a re-forward of the same
 *     album (same photos, possibly different arrival order) produces the SAME
 *     contentHash and dedups via Load's @@unique([orgId, contentHash]) → P2002,
 *     the same "already in ledger" path a single re-forwarded file takes.
 *   - COLLISION-SAFE vs a single page: a single-photo load's contentHash is the
 *     RAW sha256 of its bytes (64 hex chars). This is a sha256 OF hashes joined by
 *     "\n", so it never coincides with a single member's own byte-hash.
 *
 * The join separator ("\n") can't appear inside a hex sha256, so the concatenation
 * is unambiguous (no two different member sets can produce the same joined string).
 */
export function albumContentHash(memberSha256s: string[]): string {
  const joined = [...memberSha256s].sort().join("\n");
  return createHash("sha256").update(joined).digest("hex");
}
