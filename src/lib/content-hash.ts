import { createHash } from "node:crypto";

/**
 * SHA-256 of a file's raw bytes — the deterministic dedup key for an uploaded
 * document. Hashing the BYTES (not a user/AI field like loadNumber) means a
 * re-upload of the same file is caught no matter what the user edits in the
 * form, closing the "same rate-con, different load ID -> doubled AR" hole.
 *
 * Limit (honest): a re-scanned or re-exported copy of the same document has
 * different bytes, so a different hash. That class needs a soft business-key
 * check, not a byte hash — out of scope here.
 */
export function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}
