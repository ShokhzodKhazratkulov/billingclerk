"use client";

/**
 * Shared top-right account menu. Replaces the loose Settings gear + Logout button
 * that the old page header carried (those duplicated the sidebar's Settings link
 * and scattered sign-out). A single avatar button opens a small dropdown with
 * Settings, a theme control, and Sign out.
 *
 * Rebased onto the kit's DropdownMenu (ui/dropdown-menu → radix): real menu
 * semantics for free — arrow-key nav, typeahead, focus-return-to-trigger on close,
 * Escape/outside-click, and (for the theme control) a RadioGroup that emits
 * role="menuitemradio" + aria-checked natively (the theme-toggle e2e drives those
 * roles). No more hand-rolled outside-click / Escape listeners.
 */
import React, { useSyncExternalStore } from "react";
import Link from "next/link";
import { User, Gear, SignOut, Sun, Moon, Desktop } from "@/components/kit/icons";
import { useTheme } from "next-themes";
import { useQueryClient } from "@tanstack/react-query";
import { authClient } from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/kit/dropdown-menu";

// Stable no-op subscription for the hydration detector below — the "store"
// never changes; only the server/client snapshots differ.
const emptySubscribe = () => () => {};

const THEME_OPTIONS = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
  { value: "system", label: "System", Icon: Desktop },
] as const;

export const AccountMenu: React.FC<{ initials?: string }> = ({ initials }) => {
  const queryClient = useQueryClient();
  const { theme, setTheme } = useTheme();

  // next-themes resolves the stored theme only on the client; before mount
  // `theme` is undefined and the server render can't know it. Hydration detector
  // via useSyncExternalStore (server snapshot false, client true) so the
  // active-option highlight renders only client-side without a setState-in-effect.
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);

  const signOut = () => {
    // Drop every cached query BEFORE the redirect: a stale tenant's loads /
    // drivers must never flash if another account signs in on this browser.
    queryClient.clear();
    return authClient.signOut({
      fetchOptions: {
        onSuccess: () => {
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- End the authenticated document and its cached client state on logout.
          window.location.href = "/login";
        },
      },
    });
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Account menu"
        className={cn(
          "size-10 rounded-full bg-surface-sunken flex items-center justify-center transition-all cursor-pointer text-muted-foreground hover:text-foreground hover:bg-surface-header outline-none",
          "data-[state=open]:bg-surface-selected data-[state=open]:text-foreground"
        )}
      >
        {initials ? (
          <span className="text-2xs font-semibold uppercase">{initials}</span>
        ) : (
          <User className="w-5 h-5" weight="light" />
        )}
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" sideOffset={8} className="w-44">
        <DropdownMenuItem asChild>
          <Link href="/settings" className="cursor-pointer">
            <Gear className="w-4 h-4" weight="light" /> Settings
          </Link>
        </DropdownMenuItem>

        {/* Theme control (Light/Dark/System) — a RadioGroup so each option is a
            role="menuitemradio" with aria-checked (driven by the theme-toggle
            e2e). Highlight is client-only (mounted) to avoid a hydration
            mismatch; before mount no option is checked. */}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-2xs uppercase tracking-wide text-muted-foreground">
          Theme
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={mounted ? theme : undefined}
          onValueChange={setTheme}
        >
          <div className="flex gap-1 px-1 pb-1">
            {THEME_OPTIONS.map(({ value, label, Icon }) => (
              <DropdownMenuRadioItem
                key={value}
                value={value}
                aria-label={label}
                // Segmented look: no indicator dot, centered icon+label; keep the
                // active-highlight tied to aria-checked so it can't drift.
                // Ant appends its itemIcon after the label; target that class
                // specifically. The retired Radix-era `span:first-child` rule
                // hid Ant's entire title wrapper and erased the option name.
                className="flex flex-1 flex-col items-center gap-1 rounded-sm py-2 pl-2 pr-2 text-2xs font-medium text-muted-foreground data-highlighted:bg-muted data-highlighted:text-foreground data-[state=checked]:bg-muted data-[state=checked]:text-foreground [&>.ant-menu-item-icon]:hidden"
                onSelect={(e) => e.preventDefault()} // pick a theme without closing the menu
              >
                <Icon className="w-4 h-4" weight="light" />
                {label}
              </DropdownMenuRadioItem>
            ))}
          </div>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />

        <DropdownMenuItem
          variant="destructive"
          onSelect={signOut}
          className="cursor-pointer"
        >
          <SignOut className="w-4 h-4" weight="light" /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
