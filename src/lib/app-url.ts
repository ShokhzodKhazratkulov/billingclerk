/**
 * Canonical public application origin.
 *
 * Keep this module import-free so both server and client-safe helpers can use
 * it without crossing the client/server bundle boundary (DEFECT_LOG C-8).
 */
export function appBaseUrl(): string {
  // NEXT_PUBLIC_APP_URL is the MCP/Telegram canonical URL. BETTER_AUTH_URL is
  // the established local/preview auth URL and must win over the production
  // fallback when the newer public variable is not configured. The fallback is
  // the Haulspan production origin since the 2026-09-07 domain cutover
  // (docs/HAULSPAN_BRAND_ROLLOUT.md, "Domain ownership and cutover"); the
  // retired billing-clerk.vercel.app host stays reachable only through
  // BETTER_AUTH_TRUSTED_ORIGINS for sessions that predate the cutover.
  const configured =
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    process.env.BETTER_AUTH_URL?.trim() ||
    "https://haulspan.app";
  const url = new URL(configured);
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("Application base URL must be an absolute HTTP(S) origin");
  }
  return url.origin;
}

/** Build an absolute URL against the canonical public application origin. */
export function appUrl(path: string): string {
  return `${appBaseUrl()}${path.startsWith("/") ? path : `/${path}`}`;
}
