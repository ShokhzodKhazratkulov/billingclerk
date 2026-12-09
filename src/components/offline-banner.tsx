"use client";

/**
 * Slim fixed banner shown ONLY while the browser is offline. TanStack keeps
 * serving last-loaded data when the network drops but gives the user zero
 * signal — a stale dashboard looks live. This subscribes to TanStack's
 * onlineManager (the single source of truth the QueryClient already pauses
 * fetches against) via useSyncExternalStore, so the banner and the query layer
 * agree on "online" and there is no second navigator.onLine listener to drift.
 */
import * as React from "react";
import { onlineManager } from "@tanstack/react-query";
import { Alert } from "antd";
import { WifiSlash } from "@/components/kit/icons";
import { useTmaPortalTheme } from "@/lib/tma/platform/portal-theme";

// Server + first client render must agree, so getServerSnapshot returns `true`
// (online): rendering nothing on the server matches the client's mounted state
// before any offline event, avoiding a hydration mismatch flash.
function subscribe(onChange: () => void): () => void {
  return onlineManager.subscribe(onChange);
}

/**
 * OfflineBanner is mounted ONCE, globally, in providers.tsx — the same
 * instance renders for both the desktop TMS and the driver TMA (Telegram
 * Mini App) routes, branching on `useTmaPortalTheme()`. BD-2 bans antd from
 * ever entering the TMA tree, so the `tmaTheme` branch below stays the
 * original plain-`<div>` markup (zero antd, unchanged from pre-migration);
 * only the DEFAULT (non-TMA, desktop) branch adopts antd `Alert`.
 */
export function OfflineBanner() {
  const tmaTheme = useTmaPortalTheme();
  const isOnline = React.useSyncExternalStore(
    subscribe,
    () => onlineManager.isOnline(),
    () => true
  );

  if (isOnline) return null;

  if (tmaTheme) {
    return (
      <div
        role="status"
        aria-live="polite"
        data-tma-portal-theme={tmaTheme}
        className="fixed inset-x-0 top-0 z-[100] flex min-h-11 items-center justify-center gap-2 border-b px-4 text-xs font-medium"
        style={{
          paddingTop:
            "calc(var(--tg-safe-area-inset-top, 0px) + var(--tg-content-safe-area-inset-top, 0px) + 6px)",
          paddingBottom: "6px",
          background: "var(--tma-portal-warning-bg)",
          color: "var(--tma-portal-warning-text)",
          borderColor: "var(--tma-portal-warning-border)",
          fontFamily: "var(--tma-portal-font)",
        }}
      >
        <WifiSlash className="h-3.5 w-3.5 shrink-0" weight="bold" />
        You&apos;re offline — showing last-loaded data
      </div>
    );
  }

  return (
    <div role="status" aria-live="polite" className="fixed inset-x-0 top-0 z-[100]">
      <Alert
        banner
        type="warning"
        showIcon
        icon={<WifiSlash className="h-3.5 w-3.5 shrink-0" weight="bold" />}
        title="You're offline — showing last-loaded data"
        className="justify-center gap-2 border-b border-warning/30 bg-warning-bg px-4 py-1.5 text-xs font-medium text-warning"
      />
    </div>
  );
}
