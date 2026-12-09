"use client";

/**
 * Writes the resolved host theme and viewport insets onto DOM custom
 * properties. Platform-layer by definition (it touches the DOM), so the shell
 * consumes it rather than reaching for Telegram itself.
 */

import type { HostThemeSnapshot, ViewportSnapshot } from "@/lib/tma/core/capabilities";
import { tmaTokens, type RgbTriplet } from "@/lib/tma/core/tokens";
import { resolveRuntimeTheme } from "@/lib/tma/core/theme";
import { applyTmaPortalTheme } from "@/lib/tma/platform/portal-theme-writer";

function rgb([red, green, blue]: RgbTriplet): string {
  return `rgb(${red} ${green} ${blue})`;
}

/**
 * Map a host theme snapshot onto the --tma-* custom properties.
 *
 * Host colors are not trusted blindly: resolveRuntimeTheme rejects any set that
 * would drop ink below WCAG AA on the authored tonal surfaces and falls back
 * coherently to the Signal Lane theme. Portals rendered outside .tma-root
 * (toasts) receive the same resolved scheme.
 */
export function applyHostTheme(root: HTMLElement, snapshot: HostThemeSnapshot): void {
  const scheme = snapshot.scheme;
  const theme = resolveRuntimeTheme(
    {
      background: snapshot.background,
      text: snapshot.text,
      hint: snapshot.hint,
      canvas: snapshot.canvas,
      section: snapshot.section ?? snapshot.background,
    },
    tmaTokens.color[scheme]
  );

  root.style.setProperty("--tma-theme-bg", rgb(theme.background));
  root.style.setProperty("--tma-theme-text", rgb(theme.text));
  root.style.setProperty("--tma-theme-hint", rgb(theme.hint));
  root.style.setProperty("--tma-theme-canvas", rgb(theme.canvas));
  root.style.setProperty("--tma-theme-section", rgb(theme.section));

  root.classList.toggle("tma-dark", scheme === "dark");
  root.classList.toggle("tma-light", scheme === "light");
  root.dataset.tmaTheme = scheme;
  applyTmaPortalTheme(scheme, theme);
}

/**
 * Publish safe-area insets as CSS custom properties.
 *
 * Telegram sets --tg-safe-area-inset-* on <html> itself on 8.0+, but the values
 * are written here from the live capability snapshot so that (a) clients below
 * 8.0 get explicit zeros instead of unresolved vars, and (b) sticky chrome
 * reacts to safeAreaChanged/contentSafeAreaChanged rather than being positioned
 * once at mount.
 */
export function applyViewportInsets(root: HTMLElement, snapshot: ViewportSnapshot): void {
  const { safeArea, contentSafeArea } = snapshot;
  root.style.setProperty("--tma-safe-top", `${safeArea.top}px`);
  root.style.setProperty("--tma-safe-bottom", `${safeArea.bottom}px`);
  root.style.setProperty("--tma-safe-left", `${safeArea.left}px`);
  root.style.setProperty("--tma-safe-right", `${safeArea.right}px`);
  root.style.setProperty("--tma-content-safe-top", `${contentSafeArea.top}px`);
  root.style.setProperty("--tma-content-safe-bottom", `${contentSafeArea.bottom}px`);

  // Combined offsets: sticky headers must clear the device notch AND the
  // Telegram chrome overlaying content, which is why these are summed rather
  // than either one used alone.
  root.style.setProperty("--tma-chrome-top", `${safeArea.top + contentSafeArea.top}px`);
  root.style.setProperty("--tma-chrome-bottom", `${safeArea.bottom + contentSafeArea.bottom}px`);

  const declareFallback = (name: string, value: string) => {
    if (!getComputedStyle(root).getPropertyValue(name).trim()) {
      root.style.setProperty(name, value);
    }
  };
  declareFallback("--tg-viewport-stable-height", "100dvh");
}
