"use client";

/**
 * Driver TMA (S3) — the app shell: boot sequence (ready/expand/theme), the
 * "Open from Telegram" fallback for plain-browser visits, the identity header
 * (org · driver · role badge), and loading/error boundaries around the routed
 * screen content. ZERO SERVER IMPORTS (C-8).
 */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { useHostReady, useTmaPlatform } from "@/lib/tma/platform/provider";
import { applyHostTheme, applyViewportInsets } from "@/lib/tma/platform/theme-binding";
import { clearTmaPortalTheme } from "@/lib/tma/platform/portal-theme-writer";
import { tmaJson, TmaAuthError, TmaNotConfiguredError } from "@/lib/tma/request";
import { TmaVisualKit } from "./visual-kits";
import { tmaVisualKitCatalog } from "./visual-kit-registry";
import { TmaToastViewport } from "./tma-toast";

export interface TmaMeVM {
  role: "owner" | "driver";
  driverName: string | null;
  orgName: string | null;
}

export function TmaShell({ children }: { children: React.ReactNode }) {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const [inTelegram, setInTelegram] = React.useState<boolean | null>(null);

  const platform = useTmaPlatform();
  // The provider owns the boot poll: the telegram-web-app.js <Script> is
  // afterInteractive, so window.Telegram.WebApp may not exist at mount and a
  // single boot attempt would permanently skip ready()/expand() (stuck native
  // loader / compact viewport). `hostReady` flips once boot succeeds.
  const hostReady = useHostReady();

  React.useEffect(() => {
    // Booting only means the script loaded — Telegram.WebApp can exist even in
    // a plain browser. Auth validity is `initData` presence, which isHosted reads.
    if (hostReady) setInTelegram(platform.isHosted);
  }, [hostReady, platform]);

  React.useEffect(() => {
    // A genuine plain-browser visit never boots; cap the wait so it falls
    // through to the "open from Telegram" screen instead of spinning forever.
    if (hostReady) return;
    const timer = setTimeout(() => setInTelegram(platform.isHosted), 5_000);
    return () => clearTimeout(timer);
  }, [hostReady, platform]);

  React.useEffect(
    () => () => {
      clearTmaPortalTheme();
    },
    []
  );

  // Theme and safe-area insets follow the host for the shell's lifetime.
  // Subscribing rather than sampling at mount is what keeps sticky chrome clear
  // of the notch as Telegram's own chrome moves. `hostReady` re-arms both after
  // a late script load, which otherwise strands a dark-mode driver on the light
  // fallback with no subscription.
  React.useEffect(() => {
    return platform.theme.subscribe((snapshot) => {
      if (rootRef.current) applyHostTheme(rootRef.current, snapshot);
    });
  }, [platform, hostReady]);

  React.useEffect(() => {
    return platform.viewport.subscribe((snapshot) => {
      if (rootRef.current) applyViewportInsets(rootRef.current, snapshot);
    });
  }, [platform, hostReady]);

  if (inTelegram === false) {
    return (
      <div ref={rootRef} className="tma-root">
        <OpenFromTelegramScreen />
      </div>
    );
  }

  // While booting, avoid rendering API-dependent header/content.
  if (inTelegram === null) {
    return (
      <div ref={rootRef} className="tma-root">
        <div className="mx-auto flex w-full max-w-[var(--tma-content-max)] flex-1 px-4 py-4">
          <TmaSkeleton rows={4} />
        </div>
      </div>
    );
  }

  return (
    <div ref={rootRef} className="tma-root">
      <TmaToastViewport />
      <TmaHeader />
      <main className="tma-main">{children}</main>
    </div>
  );
}

function OpenFromTelegramScreen() {
  const kit = tmaVisualKitCatalog.openFromTelegram;

  return (
    <div className="mx-auto flex min-h-[100dvh] w-full max-w-[var(--tma-content-max)] items-center px-5">
      <TmaVisualKit {...kit} compact className="tma-animate-in w-full" />
    </div>
  );
}

function TmaHeader() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tma", "me"],
    queryFn: () => tmaJson<TmaMeVM>("/api/tma/me"),
    retry: (failureCount, error) =>
      !(error instanceof TmaAuthError) && !(error instanceof TmaNotConfiguredError) && failureCount < 2,
  });

  if (isError) {
    return (
      <div className="mx-4 mt-4">
        <TmaVisualKit
          {...tmaVisualKitCatalog.queryError}
          title="Couldn't load your profile"
          action={{
            label: "Retry",
            onClick: () => void refetch(),
          }}
          compact
        />
      </div>
      );
  }

  return (
    <header className="tma-header tma-panel flex items-center justify-between gap-3 border-b px-3 py-3">
      <div className="min-w-0">
        {isLoading ? (
          <div className="space-y-1">
            <div className="h-3 w-24 animate-pulse rounded-md bg-[var(--tma-secondary-bg,#f5f5f5)]" />
            <div className="h-4 w-32 animate-pulse rounded-md bg-[var(--tma-secondary-bg,#f5f5f5)]" />
          </div>
        ) : (
          <>
            <p className="tma-type-caption truncate uppercase text-[var(--tma-hint,#707579)]">
              {data?.orgName ?? "—"}
            </p>
            <p className="tma-type-body truncate text-[var(--tma-text,#0a0a0a)]">
              {data?.driverName ?? "Driver"}
            </p>
          </>
        )}
      </div>
      {data?.role && (
        <span className="shrink-0 rounded-full bg-[rgb(var(--tma-color-surface-container-high)/1)] px-2.5 py-1 text-xs font-semibold text-[var(--tma-hint,#707579)]">
          {data?.role === "owner" ? "Owner preview" : "Driver mode"}
        </span>
      )}
    </header>
  );
}

/** Simple pulse-block skeleton for list/detail loading states. */
export function TmaSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-hidden="true">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-20 animate-pulse rounded-xl bg-[var(--tma-secondary-bg,#f5f5f5)]" />
      ))}
    </div>
  );
}
