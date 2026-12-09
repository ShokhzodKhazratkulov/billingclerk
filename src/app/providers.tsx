"use client";

import { useState } from "react";
import {
  QueryClient,
  QueryClientProvider,
  QueryCache,
  type QueryClientConfig,
} from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { toast, useAntdToastBackend } from "@/components/kit/toast";
import { StyleProvider } from "@ant-design/cssinjs";
import { App as AntdApp, ConfigProvider as AntdConfigProvider } from "antd";
import { ConfirmProvider } from "@/components/kit/confirm";
import { OfflineBanner } from "@/components/offline-banner";
import { lightConfig } from "@/theme/tokens";
import { HAULSPAN_ANT_COMPONENT_DEFAULTS } from "@/theme/component-defaults";
import { ShellStateProvider } from "@/components/kit/app-shell/shell-state";

const queryClientConfig: QueryClientConfig = {
  defaultOptions: {
    queries: {
      // Data is considered fresh for 120s before a background refetch is allowed.
      staleTime: 120 * 1000,
      // Refetch on window focus is disabled to avoid Neon connection pool saturation
      // and duplicate network traffic on every tab switch. All mutations strictly
      // invalidate their relevant queries via useMutation (Class C-4).
      refetchOnWindowFocus: false,
      // Retry a failed query once before surfacing the error.
      retry: 1,
    },
  },
};

// One throttled stale-data warning. A background refetch that fails on a query
// that ALREADY has data leaves TanStack silently serving stale data with zero
// user signal — but a burst of failing queries (whole dashboard refetching) must
// not fire N toasts. We coalesce to one warning per window.
const STALE_WARN_THROTTLE_MS = 15 * 1000;

function AntdToastBridge() {
  useAntdToastBackend();
  return null;
}

function createQueryCache(): QueryCache {
  // Module-instance-scoped throttle timestamp lives in the closure so it resets
  // with the QueryClient (per Providers mount), not globally across the app.
  let lastStaleWarnAt = 0;
  return new QueryCache({
    onError: (_error, query) => {
      // Only warn when we're keeping STALE data (the silent-failure case). A
      // first-load failure has no cached data and is surfaced by the calling
      // component's own error state (QueryError / chart error card).
      if (query.state.data === undefined) return;
      const now = Date.now();
      if (now - lastStaleWarnAt < STALE_WARN_THROTTLE_MS) return;
      lastStaleWarnAt = now;
      toast.warning("Connection issue — data may be stale");
    },
  });
}

export default function Providers({
  children,
  initialSidebarCollapsed,
}: {
  children: React.ReactNode;
  /** antd migration plan §5 P1 — the `bc:sidebar` cookie, read server-side
   * in src/app/layout.tsx (D-57: no client-only lazy-init cookie read) and
   * seeded into the ShellStateContext AppShell v2 consumes
   * (src/components/kit/app-shell). Defaulted to `false` so every OTHER
   * `<Providers>` call site in the app (none exist outside layout.tsx today,
   * but tests may construct this component directly) doesn't need to know
   * about chrome-specific plumbing it doesn't use. */
  initialSidebarCollapsed?: boolean;
}) {
  // Create the client once per component instance (not on every render) so the
  // cache survives re-renders. useState ensures it is also stable in the
  // Suspense/streaming and React Strict Mode lifecycles.
  const [queryClient] = useState(
    () => new QueryClient({ ...queryClientConfig, queryCache: createQueryCache() })
  );

  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
    >
      {/* antd migration plan §3 (SSR-stable theming). `theme={lightConfig}`
          is the ONLY antd ThemeConfig ever mounted here — it never switches
          in JS (no `resolvedTheme` from next-themes feeds this). Dark mode
          is a static override sheet (src/app/antd-dark.css) applied under
          next-themes' own `.dark` class, entirely outside React. `layer`
          on StyleProvider wraps antd's regular component styles in
          `@layer antd {}` so they slot into the order declared in
          layout.tsx's <head> + globals.css (antd's own CSS-VARIABLE
          declarations are unlayered regardless of this prop — see
          src/theme/generate-antd-dark-css.ts for the measurement). */}
      <StyleProvider layer>
        <AntdConfigProvider
          theme={lightConfig}
          button={HAULSPAN_ANT_COMPONENT_DEFAULTS.button}
        >
          {/* className="contents" + the `.ant-app` typography neutralizer
              in globals.css (font-size/color/line-height/font-family:
              inherit) together make this wrapper invisible to layout AND
              typography — `display:contents` preserves the `h-full` flex
              chain from <body>, the neutralizer stops antd's own alias
              tokens from re-anchoring text for the whole tree underneath.
              `component={false}` was considered and rejected: antd
              dev-warns on that combination under cssVar mode (would fail
              gate 7's zero-console-warning rule). */}
          <AntdApp className="contents">
            <AntdToastBridge />
            <QueryClientProvider client={queryClient}>
                {/* ShellStateProvider is mounted once at app root and seeded
                    from the server-read cookie; every route uses kit/app-shell. */}
                <ShellStateProvider initialCollapsed={initialSidebarCollapsed ?? false}>
                  <OfflineBanner />
                  <ConfirmProvider>{children}</ConfirmProvider>
                </ShellStateProvider>
            </QueryClientProvider>
          </AntdApp>
        </AntdConfigProvider>
      </StyleProvider>
    </ThemeProvider>
  );
}
