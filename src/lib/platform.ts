/**
 * Platform detection for keyboard-shortcut hints. Mac uses ⌘ (Meta); every other
 * platform shows "Ctrl". Detection reads the client `navigator` only — on the
 * server (SSR) and where navigator is absent, both functions report non-Mac so
 * the server default is stable "Ctrl" (callers must render the real glyph only
 * after hydration to avoid a mismatch on Mac).
 */

/** True only when running on a Mac client; false on server / unknown platform. */
export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  // userAgentData.platform is the modern, non-deprecated source; fall back to
  // the legacy navigator.platform where UA-CH is unavailable.
  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  const platform = uaData?.platform ?? navigator.platform ?? "";
  return platform.toLowerCase().includes("mac");
}

/** The modifier-key glyph to show in shortcut hints for the current platform. */
export function modKeyGlyph(): "⌘" | "Ctrl" {
  return isMacPlatform() ? "⌘" : "Ctrl";
}
