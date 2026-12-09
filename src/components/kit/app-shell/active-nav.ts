/**
 * Pure route-matching logic for the antd `<Menu selectedKeys>` prop.
 *
 * Mirrors the legacy `src/components/app-shell.tsx` `isActive()` predicate
 * exactly (prefix match; "/" matches only the exact root), but antd's Menu
 * wants a single `selectedKeys` array rather than the per-link boolean the
 * legacy `.map()` computed inline — `getActiveNavKey` picks the single BEST
 * (longest-matching) href so a nested route like `/dispatch/123` resolves to
 * `/dispatch`, never to an unrelated shorter prefix.
 *
 * ZERO SERVER IMPORTS (C-8): no React, no next/*, pure string logic only —
 * testable in a plain vitest node environment.
 */

export function isNavHrefActive(href: string, pathname: string): boolean {
  return href === "/" ? pathname === "/" : pathname.startsWith(href);
}

export function getActiveNavKey(
  pathname: string,
  hrefs: readonly string[]
): string | undefined {
  let best: string | undefined;
  for (const href of hrefs) {
    if (!isNavHrefActive(href, pathname)) continue;
    if (best === undefined || href.length > best.length) best = href;
  }
  return best;
}
