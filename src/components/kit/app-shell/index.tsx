"use client";

/**
 * antd migration plan §5 P1 — AppShell v2, rebuilt on antd `Layout`
 * (Sider + Header + Content) + `Menu` + `Drawer`, replacing
 * the retired hand-rolled `<aside>`/`<Sheet>` chrome.
 *
 * This is the sole desktop TMS shell. Every authenticated route shares its
 * geometry, navigation, command entry point, mobile Drawer, and topbar.
 *
 * Behavior inventory (every legacy AppShell behavior, preserved-how):
 *   - Nav items/routes/icons/active-route logic: `@/lib/nav` NAV (unchanged
 *     source of truth) + `getActiveNavKey()` (./active-nav.ts, pure,
 *     tested) feeding antd `Menu selectedKeys`.
 *   - Role-gated nav visibility: `canAccessRoute()` (unchanged import from
 *     `@/lib/nav-access`), fail closed while the role loads.
 *   - Collapse state + `bc:sidebar` cookie, SSR-stable / no flash:
 *     `useShellState()` (./shell-state.tsx), seeded server-side — see
 *     src/app/layout.tsx + src/app/providers.tsx.
 *   - Cmd/Ctrl+B toggle: bound here (not in the always-mounted
 *     ShellStateProvider) so it only fires while a v2-shell page is
 *     mounted — see shell-state.tsx's file header for why.
 *   - Mac vs "Ctrl" glyph, hydration-safe: same `useSyncExternalStore`
 *     pattern + `modKeyGlyph()` as legacy.
 *   - Collapse toggle button placement (beside global search, both states) +
 *     tooltip: antd `Tooltip` + `KitButton` (BD-20 adapter) in the top bar.
 *   - Mobile nav: antd `Drawer` (placement="left", explicit size matching
 *     the legacy Sheet's 288px, NOT the plan's generic 480 Drawer
 *     component-token default — see the size comment below) replacing the
 *     radix `Sheet`; closes on navigate via `onNavigate` threaded into
 *     `buildNavMenuItems`. forceExpanded parity: the Drawer's Menu always
 *     passes `collapsed={false}` regardless of the desktop rail's state.
 *   - Settings nav item: a SEPARATE `<Menu>` below a border-top divider in
 *     both the Sider and the Drawer, matching the legacy layout exactly
 *     (Settings was never part of the NAV array).
 *   - Skip link: unchanged markup, first child of the shell so it stays the
 *     first focusable element.
 *   - `hasSider` explicit (D-58): passed literally `true` on the outer
 *     `<Layout>` rather than relying on antd's children-based
 *     auto-detection, so the SSR HTML carries `ant-layout-has-sider`
 *     deterministically.
 *   - Sider/Menu theme mismatch trap: `<Sider theme="light">` (antd's Sider
 *     defaults to `theme="dark"` — a navy `#001529` background — while Menu
 *     defaults light; leaving Sider's default would paint a dark rail under
 *     a light Menu) PLUS explicit `Layout.siderBg`/`Menu.item*`
 *     component tokens in src/theme/tokens.ts sourced from the house
 *     `--sidebar` family, so the color is pinned even if the `theme` prop
 *     and the token ever disagree.
 *   - Top bar: New-Load entry point (`NewLoadAction`), org switcher
 *     (`OrganizationSwitcher`), ops-status trust chip (`./ops-status-chip`,
 *     ported 1:1), command-palette trigger, account menu (`AccountMenu`),
 *     mobile hamburger + overflow menu (antd `Dropdown` replacing the
 *     legacy radix `DropdownMenu` — same "Search" proxy-via-window-event"
 *     behavior). The Ant `<Header>` itself owns sticky positioning so its
 *     child is not constrained by a one-row containing block; the inner div
 *     owns the translucent surface and safe-area padding.
 *   - Command palette (`CommandPalette`) + `ShortcutsDialog`: mounted once
 *     per shell instance, unchanged.
 *   - `main`/skip-link target: antd `Layout.Content` already renders a
 *     native `<main>` (verified: node_modules/antd/es/layout/layout.js),
 *     so `id="main-content"`/`tabIndex={-1}` are passed straight through
 *     rather than nesting a second `<main>` inside it.
 *
 * ZERO SERVER IMPORTS (C-8): Ant + the client-safe icon adapter + the mounted product
 * components below are all client-only; nothing here touches
 * db/with-org/qbo/pg.
 */
import React, { useEffect, useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { Dropdown, Layout, Menu, Drawer, Tooltip as AntdTooltip } from "antd";
import {
  Gear,
  List,
  DotsThree,
  MagnifyingGlass,
  RailCollapse,
  RailExpand,
  X,
} from "@/components/kit/icons";
import { KitButton } from "@/components/kit/button";
import { NAV, type NavItem } from "@/lib/nav";
import { useNavBadges } from "@/lib/hooks/use-nav-badges";
import { NewLoadAction } from "@/components/ingestion-sidebar";
import { AccountMenu } from "@/components/account-menu";
import { CommandPalette, CommandPaletteTrigger } from "@/components/command-palette";
import { ShortcutsDialog } from "@/components/shortcuts-dialog";
import { useMe } from "@/lib/hooks/use-me";
import { useTripSettings } from "@/lib/hooks/use-trip-settings";
import { canAccessRoute } from "@/lib/nav-access";
import { canAccessOffice } from "@/lib/office-access";
import { modKeyGlyph } from "@/lib/platform";
import { OrganizationSwitcher } from "@/components/organization-switcher";
import { TooltipProvider } from "@/components/kit/tooltip";
import { useShellState } from "./shell-state";
import { activateNavMenuItemOnSpace, buildNavMenuItems } from "./nav-items";
import { getActiveNavKey } from "./active-nav";
import { OpsStatusChip } from "./ops-status-chip";
import { NotificationsBell } from "./notifications-bell";
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { HaulspanMark } from "@/components/brand/haulspan-mark";
import { HAULSPAN_GEOMETRY } from "@/theme/geometry";
import { MemberAccessLanding } from "@/components/member-access-landing";

const { Sider, Header, Content } = Layout;

// Pixel dimensions come from the shared 4px geometry contract.
const SIDER_WIDTH = HAULSPAN_GEOMETRY.shell.sidebarExpanded;
const SIDER_COLLAPSED_WIDTH = HAULSPAN_GEOMETRY.shell.sidebarCollapsed;
// Legacy `SheetContent` was `w-72 max-w-[85vw]` (288px) — deliberately NOT
// the plan §4 generic 480px Drawer size (that
// default is unset in tokens.ts today; when a later phase, e.g. P2's
// load-drawer, needs it, it lands there). This instance overrides size
// explicitly, which always wins over any component-token default.
const MOBILE_DRAWER_WIDTH = 288;

// Settings is intentionally NOT in `@/lib/nav`'s NAV array (see that file's
// own header comment) — both shells render it as a separate item below a
// divider. Module-level constant (not per-render useMemo): fully static.
const SETTINGS_NAV_ITEM: readonly [NavItem] = [
  { href: "/settings", label: "Settings", icon: Gear, group: "Account" },
];

const emptySubscribe = () => () => {};

export const AppShell: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const pathname = usePathname() ?? "";
  const { collapsed, toggle } = useShellState();
  const [mobileOpen, setMobileOpen] = useState(false);
  const mobileNavTitleId = React.useId();
  const { data: me, isPending: roleLoading, isError: roleError, refetch: refetchMe } = useMe();
  const [retryingAccess, setRetryingAccess] = useState(false);
  const { data: tripSettings } = useTripSettings();
  const { counts: badgeByHref, titles: badgeTitles } = useNavBadges(me?.role);

  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const mod = mounted ? modKeyGlyph() : "Ctrl";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  const visibleNav = React.useMemo(() => {
    const permitted = NAV.filter((item) => canAccessRoute(me?.role, item.href))
      .filter((item) => item.href !== "/trips" || tripSettings?.tripsEnabled === true);
    if (!tripSettings?.tripsEnabled || tripSettings.defaultOperationsView !== "trips") {
      return permitted;
    }
    return [...permitted].sort((left, right) => {
      if (left.href === "/trips" && right.href === "/dispatch") return -1;
      if (left.href === "/dispatch" && right.href === "/trips") return 1;
      return 0;
    });
  }, [me?.role, tripSettings]);
  const allHrefs = React.useMemo(
    () => [...visibleNav.map((item) => item.href), "/settings"],
    [visibleNav]
  );
  const activeKey = getActiveNavKey(pathname, allHrefs);
  const mainSelectedKeys = activeKey && activeKey !== "/settings" ? [activeKey] : [];
  const settingsSelectedKeys = activeKey === "/settings" ? [activeKey] : [];

  const desktopMainItems = buildNavMenuItems({
    items: visibleNav,
    collapsed,
    badgeByHref,
    badgeTitles,
    activeKey,
  });
  const desktopSettingsItems = buildNavMenuItems({
    items: SETTINGS_NAV_ITEM,
    collapsed,
    badgeByHref: {},
    badgeTitles: {},
    activeKey,
  });

  const closeMobile = () => setMobileOpen(false);
  const mobileMainItems = buildNavMenuItems({
    items: visibleNav,
    collapsed: false,
    badgeByHref,
    badgeTitles,
    activeKey,
    onNavigate: closeMobile,
  });
  const mobileSettingsItems = buildNavMenuItems({
    items: SETTINGS_NAV_ITEM,
    collapsed: false,
    badgeByHref: {},
    badgeTitles: {},
    activeKey,
    onNavigate: closeMobile,
  });

  // Page/API guards enforce access on the server. This also withholds cached
  // office controls while the client's identity is loading or has changed.
  if (roleError || retryingAccess) {
    return <MemberAccessLanding email={me?.email} isDriver={false} accessError={{
      retrying: retryingAccess,
      retry: async () => {
        setRetryingAccess(true);
        try { await refetchMe(); } finally { setRetryingAccess(false); }
      },
    }} />;
  }
  if (roleLoading) {
    return <main className="p-6" role="status">Checking access…</main>;
  }
  if (!canAccessOffice(me?.role)) {
    return <MemberAccessLanding email={me?.email} isDriver={me?.role === "driver"} />;
  }

  return (
    <TooltipProvider>
    <Layout hasSider className="min-h-screen">
      {/* Skip link — first focusable element, visually hidden until focused. */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground focus:outline-none focus:ring-2 focus:ring-ring"
      >
        Skip to content
      </a>

      {/* Sidebar — desktop only (hidden below md, mirrors legacy). */}
      <Sider
        theme="light"
        collapsed={collapsed}
        collapsedWidth={SIDER_COLLAPSED_WIDTH}
        width={SIDER_WIDTH}
        trigger={null}
        className="hidden text-white md:flex md:flex-col"
        style={{ position: "sticky", top: 0, height: "100vh", overflow: "hidden auto" }}
      >
        <div
          style={{ minHeight: HAULSPAN_GEOMETRY.shell.topbarMinHeight }}
          className={
            collapsed
              ? "flex flex-col items-center justify-center gap-2 border-b px-0"
              : "flex items-center border-b px-5"
          }
        >
          <AntdTooltip title={collapsed ? HAULSPAN_IDENTITY.webProductName : undefined}>
            <Link
              href="/"
              aria-label={`${HAULSPAN_IDENTITY.webProductName} dashboard`}
              className={
                collapsed
                  ? "flex min-h-11 min-w-11 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                  : "flex items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              }
            >
              <HaulspanMark
                height={collapsed ? 8 : 12}
                className="shrink-0"
              />
              {!collapsed && (
                <span className="flex flex-col leading-none">
                  <span className="[font-family:var(--font-haulspan-display)] text-base font-bold tracking-tight text-white">
                    {HAULSPAN_IDENTITY.masterBrand}
                  </span>
                  <span className="mt-1 text-3xs font-bold tracking-[0.18em] text-[var(--haulspan-component-color-navigation-text-muted)]">
                    COMMAND
                  </span>
                </span>
              )}
            </Link>
          </AntdTooltip>
        </div>

        <nav aria-label="Primary" className="flex min-h-0 flex-1 flex-col">
          <Menu
            mode="inline"
            inlineCollapsed={collapsed}
            selectedKeys={mainSelectedKeys}
            items={desktopMainItems}
            onKeyDown={activateNavMenuItemOnSpace}
            style={{ flex: 1, borderInlineEnd: 0, paddingBlock: 12 }}
          />
        </nav>

        <nav
          aria-label="Account"
          className="border-t border-[var(--haulspan-component-color-navigation-raised)]"
        >
          <Menu
            mode="inline"
            inlineCollapsed={collapsed}
            selectedKeys={settingsSelectedKeys}
            items={desktopSettingsItems}
            onKeyDown={activateNavMenuItemOnSpace}
            style={{ borderInlineEnd: 0, paddingBlock: 12 }}
          />
        </nav>
      </Sider>

      {/* Mobile nav Drawer — the same NAV, always expanded (forceExpanded
          parity), closes on navigate or Escape/outside-click (antd Drawer
          default). z-index: Drawer.zIndexPopup component token (100,
          src/theme/tokens.ts BD-21) — no hardcoded z-index here. */}
      <Drawer
        placement="left"
        open={mobileOpen}
        onClose={closeMobile}
        size={MOBILE_DRAWER_WIDTH}
        className="haulspan-navigation-drawer"
        closeIcon={<X aria-hidden="true" className="size-5 text-white" weight="bold" />}
        title={
          <div className="flex items-center gap-2.5">
            <span id={mobileNavTitleId} className="sr-only">
              {HAULSPAN_IDENTITY.webProductName} navigation
            </span>
            <HaulspanMark height={8} className="shrink-0" />
            <span className="[font-family:var(--font-haulspan-display)] text-sm font-bold tracking-tight text-white">
              {HAULSPAN_IDENTITY.masterBrand}
            </span>
          </div>
        }
        styles={{
          section: {
            background: "var(--haulspan-component-color-navigation-chassis)",
            color: "var(--haulspan-component-color-navigation-text)",
          },
          header: {
            background: "var(--haulspan-component-color-navigation-chassis)",
            borderColor: "var(--haulspan-component-color-navigation-raised)",
            color: "var(--haulspan-component-color-navigation-text)",
          },
          body: {
            padding: 0,
            display: "flex",
            flexDirection: "column",
            background: "var(--haulspan-component-color-navigation-chassis)",
          },
          footer: {
            background: "var(--haulspan-component-color-navigation-chassis)",
          },
        }}
        aria-labelledby={mobileNavTitleId}
      >
        <nav aria-label="Primary" className="flex min-h-0 flex-1 flex-col">
          <Menu
            mode="inline"
            selectedKeys={mainSelectedKeys}
            items={mobileMainItems}
            onKeyDown={activateNavMenuItemOnSpace}
            style={{ flex: 1, borderInlineEnd: 0, paddingBlock: 12 }}
          />
        </nav>
        <nav
          aria-label="Account"
          className="border-t border-[var(--haulspan-component-color-navigation-raised)]"
        >
          <Menu
            mode="inline"
            selectedKeys={settingsSelectedKeys}
            items={mobileSettingsItems}
            onKeyDown={activateNavMenuItemOnSpace}
            style={{ borderInlineEnd: 0, paddingBlock: 12 }}
          />
        </nav>
      </Drawer>

      <Layout className="min-w-0">
        <Header
          className="sticky top-0 z-[60]"
          style={{ padding: 0, background: "transparent", height: "auto", lineHeight: "normal" }}
        >
          <div
            className="border-b border-border bg-card px-4 lg:px-6 pt-[env(safe-area-inset-top)]"
          >
            <div
              className="flex w-full min-w-0 items-center gap-1 sm:gap-3"
              style={{ minHeight: HAULSPAN_GEOMETRY.shell.topbarMinHeight }}
            >
              <KitButton
                variant="ghost"
                size="icon"
                aria-label="Open navigation menu"
                aria-expanded={mobileOpen}
                className="md:hidden -ml-1 text-muted-foreground hover:text-foreground"
                onClick={() => setMobileOpen(true)}
              >
                <List className="w-5 h-5" weight="bold" />
              </KitButton>
              <div className="hidden min-w-0 flex-1 items-center gap-3 md:flex">
                <AntdTooltip title={collapsed ? `Expand (${mod}B)` : `Collapse (${mod}B)`}>
                  <KitButton
                    variant="ghost"
                    size="icon"
                    onClick={toggle}
                    aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                  >
                    {collapsed ? <RailExpand weight="bold" /> : <RailCollapse weight="bold" />}
                  </KitButton>
                </AntdTooltip>
                <div className="min-w-0 flex-1">
                  <CommandPaletteTrigger />
                </div>
              </div>
              <div className="ml-auto flex min-w-0 items-center justify-end gap-1 sm:gap-3">
                <OrganizationSwitcher />
                <div className="hidden xl:flex items-center gap-3">
                  <OpsStatusChip />
                </div>
                <NotificationsBell />
                <NewLoadAction />
                <Dropdown
                  trigger={["click"]}
                  placement="bottomRight"
                  menu={{
                    items: [
                      {
                        key: "search",
                        label: "Search",
                        icon: <MagnifyingGlass className="w-4 h-4" />,
                        onClick: () =>
                          window.dispatchEvent(
                            new KeyboardEvent("keydown", { key: "k", metaKey: true })
                          ),
                      },
                    ],
                  }}
                >
                  <KitButton
                    variant="ghost"
                    size="icon"
                    aria-label="More"
                    className="md:hidden text-muted-foreground hover:text-foreground"
                  >
                    <DotsThree className="w-5 h-5" weight="bold" />
                  </KitButton>
                </Dropdown>
                <AccountMenu />
              </div>
            </div>
          </div>
        </Header>
        {/* Mounted once per shell so ⌘K and ? work globally rather than per-page. */}
        <CommandPalette />
        <ShortcutsDialog />
        <Content
          id="main-content"
          tabIndex={-1}
          className="scroll-mt-[var(--shell-topbar-height)] focus:outline-none"
        >
          {children}
        </Content>
      </Layout>
    </Layout>
    </TooltipProvider>
  );
};
