/**
 * antd migration plan §5 P1 (BD chrome rebuild) — `bc:sidebar` cookie
 * contract, single source of truth for both sides of the SSR-stable
 * collapse state:
 *
 *   - src/app/layout.tsx (SERVER): reads the raw cookie value via
 *     `next/headers` `cookies()` and computes the initial boolean, which it
 *     threads through <Providers initialSidebarCollapsed={...}> so the rail
 *     renders at the right width on the FIRST server-rendered paint — no
 *     client-only `useState(() => document.cookie...)` lazy initializer
 *     (that pattern is exactly the localStorage/matchMedia-in-useState-
 *     initializer trap the plan calls out: it renders the SSR-default width
 *     on the server, then snaps to the real width after hydration, i.e. a
 *     flash on every hard navigation for a returning collapsed-rail user).
 *   - src/components/kit/app-shell/shell-state.tsx (CLIENT): writes this
 *     same cookie shape on every `toggle()`.
 *
 * ZERO SERVER IMPORTS (C-8): pure string logic only, no `next/headers`, no
 * `db`/`with-org`/`qbo`/`pg`. This lets the SERVER file (layout.tsx) import
 * it safely, and also lets the CLIENT file (shell-state.tsx) import the
 * exact same constants without ever pulling a server module into the client
 * bundle — the boundary risk only runs the other way (a client module must
 * never import something that transitively requires `next/headers`/db), and
 * this module contains neither.
 */

export const SIDEBAR_COOKIE_NAME = "bc:sidebar";
export const SIDEBAR_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

/**
 * A cookie value of exactly "1" means the rail is collapsed; anything else
 * (missing, "0", garbage) means expanded. Mirrors the legacy
 * `src/components/app-shell.tsx` `readCollapsedCookie()` behavior exactly —
 * changing this would desync the two shells' interpretation of the same
 * cookie while both are mounted (P1b coexistence window).
 */
export function isSidebarCollapsedCookieValue(value: string | undefined | null): boolean {
  return value === "1";
}

/** The `Set-Cookie`-shaped string `document.cookie = ...` expects. */
export function sidebarCookieHeaderValue(collapsed: boolean): string {
  return `${SIDEBAR_COOKIE_NAME}=${collapsed ? "1" : "0"};path=/;max-age=${SIDEBAR_COOKIE_MAX_AGE_SECONDS}`;
}
