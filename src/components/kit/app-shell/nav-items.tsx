"use client";

/**
 * antd migration plan §5 P1 — builds the `<Menu items>` array shared by the
 * desktop Sider rail and the mobile Drawer nav, porting the legacy
 * `src/components/app-shell.tsx` `navLink()` behavior onto antd `Menu`
 * item shape:
 *
 *   - Expanded row: icon + label + a right-aligned count pill (only when the
 *     nav badge count is > 0). Legacy used `@/components/kit/badge`; this
 *     renders a plain styled `<span>` instead so this file — and the app
 *     shell that imports it — never re-adds `ui/badge` to the antd-migration
 *     burndown guard's legacy-importer count (`badge` is in
 *     `LEGACY_UI_FILES`, src/lib/antd-migration-guard.test.ts).
 *   - Collapsed rail: icon-only, with a small corner dot in place of the
 *     pill (legacy behavior) — the pill itself is still present in the DOM
 *     (antd never removes Menu labels on collapse, it just visually hides
 *     them), which is harmless and matches antd's own collapsed-item model.
 *   - Native antd Menu `title` (string) drives the automatic collapsed-rail
 *     tooltip — antd shows this itself when `inlineCollapsed`, so this
 *     module does not need its own Tooltip wrapper (legacy had one, driven
 *     by the `title`/`aria-label` props on the raw `<Link>`).
 *
 * Expanded desktop and mobile navigation use operational ItemGroups from
 * `NAV_GROUPS`. Ant leaves group titles visible in a collapsed inline Menu,
 * so the compact rail deliberately flattens the same leaves to icon-only
 * items while preserving order, badges, and keyboard behavior.
 *
 * ZERO SERVER IMPORTS (C-8): the client-safe icon adapter + Ant types only.
 */
import * as React from "react";
import Link from "next/link";
import type { MenuProps } from "antd";
import { NAV_GROUPS, type NavItem } from "@/lib/nav";
import { cn } from "@/lib/utils";

export type NavMenuItem = Required<MenuProps>["items"][number];
type MenuClickInfo = Parameters<NonNullable<MenuProps["onClick"]>>[0];

function forwardMenuActivationToLink(info: MenuClickInfo): void {
  const target = info.domEvent.target;
  if (!(target instanceof HTMLElement)) return;
  // Pointer activation already reached the Next Link itself. Keyboard Enter
  // is owned by rc-menu's focused <li>, so forward only that outer activation
  // to the real href without producing a second click.
  if (target.closest("a[href]")) return;
  target.closest("[role='menuitem']")?.querySelector<HTMLAnchorElement>("a[href]")?.click();
}

/** rc-menu activates items with Enter but leaves Space to scroll the page.
 * Preserve the established link contract for both activation keys. */
export function activateNavMenuItemOnSpace(
  event: React.KeyboardEvent<HTMLElement>
): void {
  if (event.key !== " " || !(event.target instanceof HTMLElement)) return;
  const item = event.target.closest("[role='menuitem']");
  const link = item?.querySelector<HTMLAnchorElement>("a[href]");
  if (!item || !link || !event.currentTarget.contains(item)) return;
  event.preventDefault();
  link.click();
}

function navItemTitle(label: string, badge: number): string {
  return badge > 0 ? `${label} (${badge})` : label;
}

function CountPill({
  count,
  active,
  title,
}: {
  count: number;
  active: boolean;
  title: string | undefined;
}) {
  return (
    <span
      aria-hidden="true"
      title={title}
      className={cn(
        "ml-auto inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md px-1.5 text-2xs font-medium tabular-nums",
        active ? "bg-primary text-primary-foreground" : "bg-surface-sunken text-muted-foreground"
      )}
    >
      {count}
    </span>
  );
}

function NavIcon({
  Icon,
  active,
  badge,
  collapsed,
  className,
}: {
  Icon: NavItem["icon"];
  active: boolean;
  badge: number;
  collapsed: boolean;
  /** rc-menu injects `ant-menu-item-icon` here. Preserve it so Ant's
   *  icon-size and icon-to-label spacing tokens reach our facade wrapper. */
  className?: string;
}) {
  return (
    <span className={cn("relative inline-flex shrink-0", className)}>
      <Icon size={24} weight={active ? "bold" : "light"} aria-hidden="true" />
      {/* Corner dot — collapsed-rail-only stand-in for the pill (legacy
          behavior: the rail is icon-only, a full pill would not fit). */}
      {badge > 0 && collapsed && (
        <span
          aria-hidden="true"
          className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-primary ring-2 ring-background"
        />
      )}
    </span>
  );
}

export function buildNavMenuItems({
  items,
  collapsed,
  badgeByHref,
  badgeTitles,
  activeKey,
  onNavigate,
}: {
  items: readonly NavItem[];
  /** Desktop rail's real collapse state, or `false` for the mobile Drawer
   * (which always renders forceExpanded, matching legacy `forceExpanded`). */
  collapsed: boolean;
  badgeByHref: Record<string, number>;
  /** Per-href hover title. `undefined` for a badge whose count has no
   * explanatory title (e.g. an empty inbox breakdown) — `CountPill`'s
   * `title` prop already accepts `undefined`, matching `NavBadges["titles"]`
   * (`@/lib/hooks/use-nav-badges`) exactly rather than over-narrowing it. */
  badgeTitles: Record<string, string | undefined>;
  /** The single href `getActiveNavKey()` resolved for the current pathname —
   * antd's own `.ant-menu-item-selected` styling (bold-ish weight via
   * `itemSelectedColor`/`itemSelectedBg`) applies once this key is also
   * passed to the Menu's `selectedKeys` prop; this drives the icon
   * weight + pill tint, which are NOT covered by antd's selected styling. */
  activeKey: string | undefined;
  /** Closes the mobile Drawer on navigate; `undefined` on desktop. */
  onNavigate?: () => void;
}): NavMenuItem[] {
  const buildLeaf = (item: NavItem): NavMenuItem => {
    const badge = badgeByHref[item.href] ?? 0;
    const title = navItemTitle(item.label, badge);
    const active = item.href === activeKey;
    return {
      key: item.href,
      title,
      onClick: forwardMenuActivationToLink,
      icon: <NavIcon Icon={item.icon} active={active} badge={badge} collapsed={collapsed} />,
      label: (
        <Link
          href={item.href}
          tabIndex={-1}
          onClick={onNavigate}
          aria-current={active ? "page" : undefined}
          aria-label={collapsed ? (badge > 0 ? `${item.label}, ${badge}` : undefined) : undefined}
          className="flex w-full min-w-0 items-center justify-between gap-2"
        >
          <span className="truncate">{item.label}</span>
          {badge > 0 && !collapsed && (
            <CountPill count={badge} active={active} title={badgeTitles[item.href]} />
          )}
        </Link>
      ),
    } satisfies NavMenuItem;
  };

  // Ant leaves ItemGroup titles visible when an inline Menu collapses. Flatten
  // the rail in that state; expanded desktop and mobile navigation get the
  // same strong operational grouping.
  if (collapsed) return items.map(buildLeaf);

  return NAV_GROUPS.flatMap((group) => {
    const children = items.filter((item) => item.group === group).map(buildLeaf);
    if (children.length === 0) return [];
    return [
      {
        type: "group",
        key: `group-${group}`,
        label: (
          <span className="text-3xs font-bold uppercase tracking-[0.16em] text-[var(--haulspan-component-color-navigation-text-muted)]">
            {group}
          </span>
        ),
        children,
      } satisfies NavMenuItem,
    ];
  });
}
