"use client";

import * as React from "react";

export type TmaPortalTheme = "light" | "dark";

let currentTheme: TmaPortalTheme | null = null;
const listeners = new Set<() => void>();

export function getTmaPortalThemeSnapshot(): TmaPortalTheme | null {
  return currentTheme;
}

export function subscribeTmaPortalTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Publish only after the TMA-only writer has installed all document variables.
 * This lightweight external store is safe for global Providers: it owns no DOM
 * observer and does not import the full TMA token source.
 */
export function publishTmaPortalTheme(theme: TmaPortalTheme | null): void {
  if (theme === currentTheme) return;
  currentTheme = theme;
  for (const listener of listeners) listener();
}

/** Subscribe a global portal component to the active embedded Telegram scheme. */
export function useTmaPortalTheme(): TmaPortalTheme | null {
  return React.useSyncExternalStore(
    subscribeTmaPortalTheme,
    getTmaPortalThemeSnapshot,
    () => null
  );
}
