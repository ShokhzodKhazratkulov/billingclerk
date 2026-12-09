/**
 * Sanitize model-produced free text before storage or plain-text rendering.
 * Invisible/bidirectional formatting is removed, controls become spaces, and
 * markdown/HTML structural characters are stripped. Zero server imports so
 * model-adjacent policy modules can share one implementation safely.
 */
export function sanitizeModelText(value: unknown, maxChars: number): string {
  if (typeof value !== "string") return "";
  let cleaned = "";
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      cleaned += " ";
    } else if (!isInvisibleOrBidiFormat(code)) {
      cleaned += ch;
    }
  }
  return cleaned
    .replace(/[*_#`~|<>\\]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, Math.max(0, maxChars));
}

function isInvisibleOrBidiFormat(code: number): boolean {
  return (
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x2028 && code <= 0x202e) ||
    (code >= 0x2060 && code <= 0x2064) ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0xfeff
  );
}
