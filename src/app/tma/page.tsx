"use client";

/**
 * Driver TMA — the Mini App shell.
 *
 * Navigation is the declarative registry in core/routes.ts interpreted here: a
 * pure reducer owns the screen stack, the host BackButton pops it, and deep
 * links resolve against the registry rather than being parsed inline. The Mini
 * App stays on ONE URL (Telegram convention), so this is state, not routing.
 * react-query comes from the root layout's Providers.
 * ZERO SERVER IMPORTS anywhere in this tree (C-8).
 */
import * as React from "react";
import { House, Receipt, Stack, User } from "@phosphor-icons/react";
import { TmaShell } from "@/components/tma/tma-shell";
import { TodayScreen } from "@/components/tma/today-screen";
import { LoadsPipeline } from "@/components/tma/loads-pipeline";
import { LoadDetail } from "@/components/tma/load-detail";
import { CaptureScreen } from "@/components/tma/capture-screen";
import { SettlementView } from "@/components/tma/settlement-view";
import { ProfileScreen } from "@/components/tma/profile-screen";
import {
  TmaPlatformProvider,
  useBackNavigation,
  useTmaPlatform,
} from "@/lib/tma/platform/provider";
import {
  activeRootTab,
  canGoBack,
  currentRoute,
  initialNavState,
  navReducer,
  parseStartParam,
  routeDefinition,
  TMA_ROUTES,
  TMA_TAB_ORDER,
  type TmaRoute,
  type TmaScreenId,
} from "@/lib/tma/core/routes";

/** The provider must sit ABOVE every capability consumer, so the page itself
 *  only mounts it and the real screen tree lives in TmaPageContent. */
export default function TmaPage() {
  return (
    <TmaPlatformProvider>
      <TmaPageContent />
    </TmaPlatformProvider>
  );
}

const TAB_ICONS: Record<TmaScreenId, React.ReactNode> = {
  today: <House className="size-4" weight="regular" />,
  loads: <Stack className="size-4" weight="regular" />,
  settlement: <Receipt className="size-4" weight="regular" />,
  profile: <User className="size-4" weight="regular" />,
  load: null,
  capture: null,
};

const TAB_ICONS_ACTIVE: Record<TmaScreenId, React.ReactNode> = {
  today: <House className="size-4" weight="fill" />,
  loads: <Stack className="size-4" weight="fill" />,
  settlement: <Receipt className="size-4" weight="fill" />,
  profile: <User className="size-4" weight="fill" />,
  load: null,
  capture: null,
};

function TmaPageContent() {
  const platform = useTmaPlatform();
  const [nav, dispatch] = React.useReducer(navReducer, undefined, () => initialNavState());
  const route = currentRoute(nav);
  const rootTab = activeRootTab(nav);

  // Deep link, once on boot. The registry owns the grammar, so nothing here
  // knows what "load_abc123" means. An unrecognised payload simply leaves the
  // driver on Today rather than erroring.
  React.useEffect(() => {
    const target = parseStartParam(platform.deepLink.startParam());
    if (target) dispatch({ type: "reset", route: target });
  }, [platform]);

  // The host BackButton is the ONLY back affordance — no in-app arrow. It pops
  // the stack, and the shell hides it on a root screen.
  useBackNavigation(() => dispatch({ type: "pop" }), canGoBack(nav));

  const openLoad = React.useCallback(
    (loadId: string) => dispatch({ type: "push", route: { screen: "load", loadId } }),
    []
  );

  const openCapture = React.useCallback(
    (args: { loadId: string; token: string }) =>
      dispatch({ type: "push", route: { screen: "capture", ...args } }),
    []
  );

  const selectTab = React.useCallback(
    (screen: TmaScreenId) => {
      platform.haptics.selection();
      dispatch({ type: "selectRoot", route: { screen } as TmaRoute });
    },
    [platform]
  );

  const showTabs = routeDefinition(route).isRoot;

  return (
    <TmaShell>
      {route.screen === "today" && <TodayScreen onOpenLoad={openLoad} />}
      {route.screen === "loads" && <LoadsPipeline onOpenLoad={openLoad} />}
      {route.screen === "settlement" && <SettlementView />}
      {route.screen === "profile" && <ProfileScreen />}
      {route.screen === "load" && (
        <LoadDetail
          loadId={route.loadId}
          onBack={() => dispatch({ type: "pop" })}
          onStartCapture={({ loadId, token }) => openCapture({ loadId, token })}
        />
      )}
      {route.screen === "capture" && (
        <CaptureScreen token={route.token} onDone={() => dispatch({ type: "pop" })} />
      )}

      {showTabs && (
        <nav className="tma-tabbar sticky bottom-0" aria-label="Primary">
          {TMA_TAB_ORDER.map((screen) => {
            const active = rootTab === screen;
            return (
              <TabButton
                key={screen}
                label={TMA_ROUTES[screen].title}
                icon={active ? TAB_ICONS_ACTIVE[screen] : TAB_ICONS[screen]}
                active={active}
                onClick={() => selectTab(screen)}
              />
            );
          })}
        </nav>
      )}
    </TmaShell>
  );
}

function TabButton({
  label,
  icon,
  active,
  onClick,
}: {
  label: string;
  icon: React.ReactNode;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${label} tab`}
      aria-current={active ? "page" : undefined}
      className={`tma-tab flex-1 ${active ? "tma-tab-active" : ""}`}
    >
      {icon}
      <span className="text-xs font-semibold">{label}</span>
    </button>
  );
}
