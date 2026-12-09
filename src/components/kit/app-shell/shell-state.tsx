"use client";

/**
 * antd migration plan §5 P1 — SSR-stable sidebar-collapse state.
 *
 * ZERO SERVER IMPORTS (C-8): client-only React context; the actual
 * `cookies()` read lives in src/app/layout.tsx (server), which threads the
 * result down as a plain boolean prop — this file never touches
 * `next/headers`.
 *
 * Mounted ONCE at the app root (src/app/providers.tsx), seeded from the
 * server-computed `initialCollapsed` prop, so the value survives client-side
 * navigation between pages that render `kit/app-shell` — unlike the legacy
 * `src/components/app-shell.tsx`, which re-reads the cookie on every mount
 * (each route swap unmounts/remounts the whole shell). Both are correct; the
 * context version just avoids re-parsing the cookie on every navigation.
 *
 * Deliberately does NOT own the Cmd/Ctrl+B keydown listener — that lives in
 * `kit/app-shell/index.tsx` itself (mounted only where the v2 shell
 * actually renders) so pages still on the LEGACY shell, which binds its own
 * independent Cmd+B listener, never get a second listener firing from this
 * always-mounted provider.
 */
import * as React from "react";
import { sidebarCookieHeaderValue } from "./cookie";

interface ShellState {
  collapsed: boolean;
  toggle: () => void;
}

const ShellStateContext = React.createContext<ShellState | null>(null);

export function ShellStateProvider({
  initialCollapsed,
  children,
}: {
  initialCollapsed: boolean;
  children: React.ReactNode;
}) {
  const [collapsed, setCollapsed] = React.useState(initialCollapsed);

  const toggle = React.useCallback(() => {
    setCollapsed((c) => {
      const next = !c;
      document.cookie = sidebarCookieHeaderValue(next);
      return next;
    });
  }, []);

  const value = React.useMemo<ShellState>(() => ({ collapsed, toggle }), [collapsed, toggle]);

  return <ShellStateContext.Provider value={value}>{children}</ShellStateContext.Provider>;
}

export function useShellState(): ShellState {
  const ctx = React.useContext(ShellStateContext);
  if (!ctx) {
    throw new Error(
      "useShellState() called outside <ShellStateProvider> — it is mounted once in src/app/providers.tsx."
    );
  }
  return ctx;
}
