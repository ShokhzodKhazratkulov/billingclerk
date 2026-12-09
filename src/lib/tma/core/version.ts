/**
 * Bot API version comparison — pure, host-agnostic.
 *
 * Telegram versions are dotted decimals like "6.1", "7.10", "9.0". The
 * comparison MUST be numeric per segment, not lexicographic: "7.10" is NEWER
 * than "7.9", but string comparison gets that backwards. SecondaryButton is
 * gated at exactly 7.10, so this is a live correctness concern rather than a
 * theoretical one.
 */

/** Parse a dotted version into numeric segments. Missing/garbage segments
 *  become 0 so a malformed host version degrades to "supports nothing"
 *  rather than throwing during boot. */
export function parseVersion(version: string): number[] {
  if (typeof version !== "string") return [0];
  const segments = version
    .trim()
    .split(".")
    .map((part) => {
      const parsed = Number.parseInt(part, 10);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    });
  return segments.length > 0 ? segments : [0];
}

/**
 * True when `actual` is at least `required`. Compares segment by segment,
 * treating absent trailing segments as 0 ("8" satisfies "8.0").
 */
export function isVersionAtLeast(actual: string, required: string): boolean {
  const a = parseVersion(actual);
  const b = parseVersion(required);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left > right) return true;
    if (left < right) return false;
  }
  return true;
}
