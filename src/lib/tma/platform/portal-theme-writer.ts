"use client";

import { tmaTokens } from "../core/tokens";
import type { ResolvedRuntimeTheme } from "../core/theme";
import {
  publishTmaPortalTheme,
  type TmaPortalTheme,
} from "./portal-theme";

const PORTAL_THEME_PROPERTIES = [
  "--tma-portal-bg",
  "--tma-portal-text",
  "--tma-portal-border",
  "--tma-portal-radius",
  "--tma-portal-info-bg",
  "--tma-portal-info-text",
  "--tma-portal-info-border",
  "--tma-portal-success-bg",
  "--tma-portal-success-text",
  "--tma-portal-success-border",
  "--tma-portal-warning-bg",
  "--tma-portal-warning-text",
  "--tma-portal-warning-border",
  "--tma-portal-error-bg",
  "--tma-portal-error-text",
  "--tma-portal-error-border",
  "--tma-portal-font",
] as const;

function rgb([red, green, blue]: readonly number[]): string {
  return `rgb(${red} ${green} ${blue})`;
}

function fontStack(families: readonly string[]): string {
  return families
    .map((family) => (/[\s"]/u.test(family) ? JSON.stringify(family) : family))
    .join(", ");
}

/**
 * Theme global portals that cannot inherit from `.tma-root`.
 *
 * This writer is imported only by the TMA bridge, keeping the full token
 * object out of the global Providers bundle. Values are installed before the
 * store publishes the scheme, so consumers never render new semantics with
 * stale colors.
 */
export function applyTmaPortalTheme(
  scheme: TmaPortalTheme,
  theme: ResolvedRuntimeTheme
): void {
  if (typeof document === "undefined") return;
  const documentRoot = document.documentElement;
  const authored = tmaTokens.color[scheme];
  documentRoot.style.setProperty("--tma-portal-bg", rgb(theme.section));
  documentRoot.style.setProperty("--tma-portal-text", rgb(theme.text));
  documentRoot.style.setProperty(
    "--tma-portal-border",
    rgb(authored.inputOutline)
  );
  documentRoot.style.setProperty(
    "--tma-portal-radius",
    `${tmaTokens.radius.control}px`
  );
  // Sonner's rich-color variants do not inherit its `--normal-*` values.
  // Keep informational feedback neutral so Dispatch Blue remains reserved for
  // the primary/current action; the other variants use their authored role.
  documentRoot.style.setProperty(
    "--tma-portal-info-bg",
    rgb(authored.surface.container)
  );
  documentRoot.style.setProperty(
    "--tma-portal-info-text",
    rgb(authored.ink.primary)
  );
  documentRoot.style.setProperty(
    "--tma-portal-info-border",
    rgb(authored.inputOutline)
  );
  documentRoot.style.setProperty(
    "--tma-portal-success-bg",
    rgb(authored.success.soft)
  );
  documentRoot.style.setProperty(
    "--tma-portal-success-text",
    rgb(authored.success.ink)
  );
  documentRoot.style.setProperty(
    "--tma-portal-success-border",
    rgb(authored.success.solid)
  );
  documentRoot.style.setProperty(
    "--tma-portal-warning-bg",
    rgb(authored.warning.soft)
  );
  documentRoot.style.setProperty(
    "--tma-portal-warning-text",
    rgb(authored.warning.ink)
  );
  documentRoot.style.setProperty(
    "--tma-portal-warning-border",
    rgb(authored.warning.solid)
  );
  documentRoot.style.setProperty(
    "--tma-portal-error-bg",
    rgb(authored.danger.soft)
  );
  documentRoot.style.setProperty(
    "--tma-portal-error-text",
    rgb(authored.danger.ink)
  );
  documentRoot.style.setProperty(
    "--tma-portal-error-border",
    rgb(authored.danger.solid)
  );
  documentRoot.style.setProperty(
    "--tma-portal-font",
    fontStack(tmaTokens.typography.family.sans)
  );
  documentRoot.dataset.tmaPortalTheme = scheme;
  publishTmaPortalTheme(scheme);
}

/** Remove portal values when the TMA shell unmounts so the web app cannot leak them. */
export function clearTmaPortalTheme(): void {
  if (typeof document === "undefined") return;
  const documentRoot = document.documentElement;
  for (const property of PORTAL_THEME_PROPERTIES) {
    documentRoot.style.removeProperty(property);
  }
  delete documentRoot.dataset.tmaPortalTheme;
  publishTmaPortalTheme(null);
}
