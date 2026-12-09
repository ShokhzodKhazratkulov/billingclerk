"use client";

/**
 * SSR-safe media-query hook — the repo's first viewport-aware JS (Phase 6). Every
 * responsive branch that CSS can't express (render a Sheet-nav vs a sidebar,
 * stack a table into cards) reads a breakpoint through this.
 *
 * Built on useSyncExternalStore — the house pattern for "client-only truth that
 * must not desync on hydration" (app-shell, account-menu, command-palette all use
 * the same triple). The server snapshot is a STABLE default so the first client
 * render matches the server HTML; the real match resolves on mount and re-renders
 * once. Callers pass the default that keeps SSR correct for their surface:
 * desktop-first (`false` for a max-width query) avoids a mobile flash on the
 * common case, but a mobile-first surface can opt into `true`.
 *
 * matchMedia is undefined on the server (Next 16 RSC → client boundary), so all
 * window access is guarded and lives only in the client snapshot/subscribe.
 */
import { useSyncExternalStore } from "react";

/** Tailwind's default breakpoints (px). Mirror of the CSS `sm:`/`md:`/… prefixes
 *  so a JS branch and its sibling CSS branch flip at the SAME width. Keep in
 *  lockstep with tailwind's theme if the CSS breakpoints are ever customized. */
export const BREAKPOINTS = {
  sm: 640,
  md: 768,
  lg: 1024,
  xl: 1280,
} as const;

export type Breakpoint = keyof typeof BREAKPOINTS;

/**
 * Subscribe to a raw media query. Returns whether it currently matches.
 * @param query a media-query string, e.g. "(max-width: 767.98px)"
 * @param serverDefault the value to assume during SSR + first paint (default
 *   false, i.e. desktop-first — the query is "not matched" until proven on mount)
 */
export function useMediaQuery(query: string, serverDefault = false): boolean {
  return useSyncExternalStore(
    (onChange) => {
      // Guarded: subscribe only runs on the client, but matchMedia can still be
      // absent in exotic environments (old jsdom) — degrade to a no-op.
      if (typeof window === "undefined" || !window.matchMedia) return () => {};
      const mql = window.matchMedia(query);
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    () =>
      typeof window !== "undefined" && window.matchMedia
        ? window.matchMedia(query).matches
        : serverDefault,
    () => serverDefault
  );
}

/**
 * True below Tailwind breakpoint `bp` — the JS mirror of a `max-{bp}:` CSS branch.
 * Uses a 0.02px shave so it never overlaps the `min-width` breakpoint by a pixel
 * (same convention Tailwind/Bootstrap use for max-width queries). Desktop-first
 * default (false) so a desktop SSR render doesn't flash a mobile layout.
 *
 * Example: `useIsBelow("md")` is true at ≤767.98px — exactly where `md:` styles
 * turn OFF — so JS-driven mobile UI (hamburger, card tables) and CSS `md:` chrome
 * stay in agreement.
 */
export function useIsBelow(bp: Breakpoint): boolean {
  return useMediaQuery(`(max-width: ${BREAKPOINTS[bp] - 0.02}px)`, false);
}
