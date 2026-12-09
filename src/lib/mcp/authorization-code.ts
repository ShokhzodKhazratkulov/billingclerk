import "server-only";

import { createHash } from "node:crypto";

/** Persist only a one-way fingerprint of browser-delivered OAuth codes. */
export function hashMcpAuthorizationCode(code: string): string {
  return createHash("sha256").update(code).digest("base64url");
}
