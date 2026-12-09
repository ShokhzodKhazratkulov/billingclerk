/**
 * Open-redirect guard for the login ?next= param — the sole defense on the
 * `router.replace(dest)` sink in login/page.tsx (better-auth validates its own
 * callbackURL sink independently; this mirrors that check's shape).
 *
 * A next value is honored only when it is a same-origin relative path:
 *  - must start with a single "/" NOT followed by "/", "\", or their
 *    percent-encodings ("%2f", "%5c"). Browsers normalize "\" to "/" during
 *    URL resolution, so "/\evil.com" is protocol-relative — backslash must be
 *    rejected, not just "//".
 *  - must contain no C0 control characters: WHATWG URL parsing strips
 *    tab/CR/LF anywhere in the input, so "/\t/evil.com" would collapse to
 *    "//evil.com" after the prefix check passed.
 * Anything else (https://evil.com, javascript:..., //evil.com) falls back to
 * the default destination "/".
 */
export function safeNext(next: string | null): string {
  if (!next) return "/";
   
  if (/[\u0000-\u001f]/.test(next)) return "/";
  if (!/^\/(?!\/|\\|%2f|%5c)/i.test(next)) return "/";
  return next;
}
