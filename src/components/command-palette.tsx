"use client";

/**
 * Global ⌘K command palette — jump to any page, load, broker, or driver from
 * anywhere in the app without hunting through the sidebar or a page-local
 * search box (dispatch/billing/drivers already have their OWN in-page search
 * wired to `?q=`/`?cq=`/`?tab=` via useUrlState; this is the app-wide "get me
 * there" shortcut that lands on those same URLs).
 *
 * Same-route selections publish a history change to useUrlState so both
 * the exact selected record and the visible search hydrate together.
 *
 * The Ant-native Command boundary owns combobox/listbox behavior while Ant
 * Modal owns the one portal, focus trap, Escape/mask dismissal, and focus
 * restoration. No retired command/dialog substrate remains.
 *
 * Data is server-side now: as the user types, the (debounced) term hits
 * GET /api/search, which does the ILIKE match in Postgres and returns ≤8 rows
 * per group. Client filtering is therefore OFF (`shouldFilter={false}`)
 * — the server already ranked and bounded the results, so re-filtering them in
 * the browser would only drop valid server matches whose display string doesn't
 * contain the raw term (e.g. a load matched on origin but shown by loadNumber).
 *
 * With no term, the palette shows Recents (localStorage) + the static
 * Actions/Pages groups.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { Command } from "@/components/kit/command";
import { Modal } from "antd";
import {
  Buildings, Users, Gear, MagnifyingGlass, Plus, Truck, ClockCounterClockwise,
} from "@/components/kit/icons";
import { cn } from "@/lib/utils";
import { StatusDot } from "@/components/kit/status-dot";
import { Button } from "@/components/kit/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/kit/tooltip";
import { loadStatusVariant } from "@/lib/status-colors";
import { useSearch } from "@/lib/hooks/use-search";
import { getRecents, pushRecent, type RecentEntry } from "@/lib/palette-recents";
import { NAV } from "@/lib/nav";
import { NEW_LOAD_EVENT } from "@/lib/new-load-event";
import { useMe } from "@/lib/hooks/use-me";
import { canAccessRoute } from "@/lib/nav-access";
import { canCreateDispatchLoad } from "@/lib/dispatch-week-signals";
import { modKeyGlyph } from "@/lib/platform";
import { useTripSettings } from "@/lib/hooks/use-trip-settings";

// Stable no-op subscription for the hydration detector — matches account-menu's
// pattern. Server snapshot false, client true, so the platform-correct glyph is
// computed only after mount (server always renders "Ctrl", never mismatching Mac).
const emptySubscribe = () => () => {};

// Static page targets — DERIVED from AppShell's exported NAV (single source of
// the app's page set: href + icon) so the two can never drift. The palette uses
// its own shorter labels for two entries (the sidebar's "Billing / AR" /
// "Contact Book" read as "Billing" / "Customers" in a search list) and appends
// Settings, which the sidebar renders separately at the bottom.
const PALETTE_LABELS: Record<string, string> = {
  "/billing": "Billing",
  "/customers": "Customers",
};
const PAGES = [
  ...NAV.map((n) => ({ href: n.href, label: PALETTE_LABELS[n.href] ?? n.label, searchText: n.label, icon: n.icon })),
  { href: "/settings", label: "Settings", searchText: "Settings", icon: Gear },
];

// Leading icon per recent-entry kind — the palette's four target types.
const RECENT_ICON: Record<RecentEntry["kind"], typeof Buildings> = {
  page: MagnifyingGlass,
  load: Truck,
  customer: Buildings,
  driver: Users,
};

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  // Controlled query text so it can drive the (debounced) server search AND be
  // reset on close. Client filtering is off; this value IS the search term.
  const [query, setQuery] = useState("");
  // Recents are read from localStorage each time the palette opens (below) so a
  // jump made in another tab/route is reflected without a reload.
  const [recents, setRecents] = useState<RecentEntry[]>([]);
  const router = useRouter();
  const { data: tripSettings } = useTripSettings();
  const { data: me } = useMe();
  const term = query.trim().toLowerCase();
  const pages = PAGES.filter((page) =>
    canAccessRoute(me?.role, page.href) &&
    (page.href !== "/trips" || tripSettings?.tripsEnabled === true) &&
    `${page.label} ${page.searchText} ${page.href}`.toLowerCase().includes(term)
  );
  // Mirrors POST /api/loads; the server remains the authorization boundary.
  const showCreate = canCreateDispatchLoad(me?.role) &&
    "create load new load add load".includes(term);
  const visibleRecents = recents.filter((recent) => {
    if (!recent.href.startsWith("/") || recent.href.startsWith("//")) return false;
    try {
      const url = new URL(recent.href, "https://palette.invalid");
      if (url.origin !== "https://palette.invalid") return false;
      return canAccessRoute(me?.role, url.pathname) &&
        (url.pathname !== "/trips" || tripSettings?.tripsEnabled === true);
    } catch {
      // Stored recents can be corrupt; one invalid URL must not break search.
      return false;
    }
  });

  // Single open/close transition, driven from event paths (keydown and Modal's
  // onOpenChange) — never an effect keyed on `open`, whose synchronous setState
  // would cascade-render (lint: react-hooks/set-state-in-effect). On open we
  // re-read recents so a jump made elsewhere shows; either direction clears the
  // query so the next open starts fresh (useSearch's `enabled` drops any
  // in-flight fetch). setState calls here are pure (no reads of prior state).
  const setPaletteOpen = (next: boolean) => {
    setQuery("");
    if (next) setRecents(getRecents(PAGES));
    setOpen(next);
  };

  // A ref mirrors `open` so the once-bound keydown listener can read the latest
  // value to toggle. The ref is written in an EFFECT, not during render — the
  // React-Compiler rule (react-hooks/refs) forbids a render-body ref write.
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  // Global ⌘K / Ctrl+K toggle, mirroring AppShell's ⌘B sidebar-toggle listener.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(!openRef.current);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // Empty deps: the listener reads latest `open` via openRef, so it never needs
    // rebinding — bind once for the component's life.
  }, []);

  // Server-side search (debounced inside the hook). Only fetches while open and
  // for a non-empty term; an empty term yields empty groups so the static
  // Recents/Actions/Pages show instead.
  const { results, pending, error } = useSearch(query, open);
  const hasQuery = query.trim().length > 0;

  // Navigate and close. The persistence boundary remembers static pages only;
  // entity selections also trigger cleanup of legacy unscoped history.
  const go = (href: string, recent?: RecentEntry) => {
    if (recent) pushRecent(recent, PAGES);
    // setPaletteOpen(false) clears the query; it also re-reads recents on OPEN
    // only; page history is available next time without a redundant read.
    setPaletteOpen(false);
    if (new URL(href, window.location.origin).pathname === window.location.pathname) {
      // Same-route navigation must notify URL-backed selection/filter hooks,
      // otherwise the list changes while an unrelated detail stays selected.
      window.history.pushState(window.history.state, "", href);
      window.dispatchEvent(new PopStateEvent("popstate"));
    } else {
      router.push(href);
    }
  };

  // "Create load" action: close the palette and open the global New-Load sidebar
  // (mounted once in AppShell) via its window event — reliable on any route.
  const createLoad = () => {
    setPaletteOpen(false);
    window.dispatchEvent(new Event(NEW_LOAD_EVENT));
  };

  return (
    <Modal
      open={open}
      onCancel={() => setPaletteOpen(false)}
      title="Command palette"
      footer={null}
      width={512}
      style={{ top: "12vh" }}
      styles={{ body: { padding: 0 } }}
      destroyOnHidden
    >
    <Command
      label="Command palette results"
      className={cn(
        "w-full rounded-xl bg-popover text-popover-foreground",
        "overflow-hidden"
      )}
      // OFF: the SERVER already ranked + bounded the data groups (ILIKE match in
      // Postgres). A second client filter would re-drop server matches whose
      // display string doesn't contain the raw term (a load matched on origin but
      // labeled by loadNumber). The static Actions/Pages/Recents groups carry
      // explicit filtering above so page/action matches remain available.
      shouldFilter={false}
    >
      <Command.Input
        autoFocus
        value={query}
        onValueChange={setQuery}
        placeholder="Search pages, loads, brokers, drivers…"
      />

      <Command.List className="max-h-[60vh] overflow-y-auto p-2">
        {/* With filtering off, we drive the "no results" line off the
            actual query state instead. `pending` (from useSearch) stays true
            across BOTH the debounce window AND the in-flight fetch, so this
            shows ONLY once the search for the CURRENT term has actually resolved
            empty — never as a flash while an answer is still on the way. */}
        {hasQuery && pending && (
          <div role="status" className="py-3 text-center text-sm text-muted-foreground">Searching…</div>
        )}
        {hasQuery && !pending && error && (
          <div role="alert" className="py-3 text-center text-sm text-muted-foreground">
            Search is unavailable. Try again by changing your search.
          </div>
        )}
        {hasQuery &&
          !pending && !error && pages.length === 0 && !showCreate &&
          results.loads.length === 0 &&
          results.customers.length === 0 &&
          results.drivers.length === 0 && (
            <div role="status" className="py-6 text-center text-sm text-muted-foreground">
              No results found.
            </div>
          )}

        {/* Recents — only on the empty query (they'd be noise once searching). */}
        {!hasQuery && visibleRecents.length > 0 && (
          <Command.Group heading="Recent pages">
            {visibleRecents.map((r) => {
              const Icon = RECENT_ICON[r.kind] ?? ClockCounterClockwise;
              return (
                <Command.Item
                  key={r.href}
                  value={`recent-${r.kind}-${r.href}`}
                  onSelect={() => go(r.href, r)}
                  className={cn(
                    "flex items-center gap-2.5 rounded-md px-2 py-2 text-sm cursor-pointer",
                    "data-[selected=true]:bg-muted data-[selected=true]:text-foreground text-foreground/90"
                  )}
                >
                  <Icon className="w-4 h-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">{r.label}</span>
                </Command.Item>
              );
            })}
          </Command.Group>
        )}

        {/* Local targets are filtered explicitly; server-ranked rows are not. */}
        {showCreate && (
          <Command.Group heading="Actions">
            <Command.Item
              value="Create load new load add load"
              onSelect={createLoad}
              className={cn(
                "flex items-center gap-2.5 rounded-md px-2 py-2 text-sm cursor-pointer",
                "data-[selected=true]:bg-muted data-[selected=true]:text-foreground text-foreground/90"
              )}
            >
              <Plus className="w-4 h-4 shrink-0 text-muted-foreground" />
              Create load
            </Command.Item>
          </Command.Group>
        )}

        {pages.length > 0 && (
          <Command.Group heading="Pages">
            {pages.map(({ href, label, icon: Icon }) => (
              <Command.Item
                key={href}
                value={label}
                onSelect={() => go(href, { href, label, kind: "page" })}
                className={cn(
                  "flex items-center gap-2.5 rounded-md px-2 py-2 text-sm cursor-pointer",
                  "data-[selected=true]:bg-muted data-[selected=true]:text-foreground text-foreground/90"
                )}
              >
                <Icon className="w-4 h-4 shrink-0 text-muted-foreground" />
                {label}
              </Command.Item>
            ))}
          </Command.Group>
        )}

        {results.loads.length > 0 && (
          <Command.Group heading="Loads">
            {results.loads.map((load) => {
              const primary = load.loadNumber || load.customerName;
              // Same q the dispatch page's own search box writes to the URL
              // (useUrlState("q", ...) in dispatch-board.tsx) — landing here
              // pre-fills that box instead of duplicating its filter logic.
              const q = encodeURIComponent(load.loadNumber || load.customerName || "");
              const href = `/dispatch?q=${q}&load=${encodeURIComponent(load.id)}`;
              return (
                <Command.Item
                  key={load.id}
                  // value must be unique per item; the
                  // id keeps two loads with the same number/lane distinguishable.
                  value={`load-${load.id}`}
                  onSelect={() => go(href, { href, label: primary, kind: "load" })}
                  className={cn(
                    "flex items-center justify-between gap-3 rounded-md px-2 py-2 text-sm cursor-pointer",
                    "data-[selected=true]:bg-muted data-[selected=true]:text-foreground text-foreground/90"
                  )}
                >
                  <div className="flex flex-col min-w-0">
                    <span className="truncate font-medium">{primary}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {(load.origin || "—")} → {(load.destination || "—")}
                    </span>
                  </div>
                  <StatusDot variant={loadStatusVariant(load.status)} className="shrink-0">
                    {load.status === "InTransit" ? "In Transit" : load.status}
                  </StatusDot>
                </Command.Item>
              );
            })}
          </Command.Group>
        )}

        {results.customers.length > 0 && (
          <Command.Group heading="Brokers">
            {results.customers.map((customer) => {
              // Broker search lands on the standalone Contact Book (`/customers`,
              // ?q= pre-fill) — the Billing page's own Customers/AR tab was
              // removed from the nav (WS-2); its data/route are unaffected, just
              // no longer a navigable destination from here.
              const href = `/customers?q=${encodeURIComponent(customer.name)}`;
              return (
                <Command.Item
                  key={customer.id}
                  value={`customer-${customer.id}`}
                  onSelect={() => go(href, { href, label: customer.name, kind: "customer" })}
                  className={cn(
                    "flex items-center gap-2.5 rounded-md px-2 py-2 text-sm cursor-pointer",
                    "data-[selected=true]:bg-muted data-[selected=true]:text-foreground text-foreground/90"
                  )}
                >
                  <Buildings className="w-4 h-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">{customer.name}</span>
                </Command.Item>
              );
            })}
          </Command.Group>
        )}

        {results.drivers.length > 0 && (
          <Command.Group heading="Drivers">
            {results.drivers.map((driver) => {
              // Keep the ID and text filter in the deep link so selecting a
              // driver opens the intended record. Entity history is not persisted.
              const href = `/drivers?driver=${encodeURIComponent(driver.id)}&q=${encodeURIComponent(driver.name)}`;
              return (
                <Command.Item
                  key={driver.id}
                  value={`driver-${driver.id}`}
                  onSelect={() => go(href, { href, label: driver.name, kind: "driver" })}
                  className={cn(
                    "flex items-center gap-2.5 rounded-md px-2 py-2 text-sm cursor-pointer",
                    "data-[selected=true]:bg-muted data-[selected=true]:text-foreground text-foreground/90"
                  )}
                >
                  <Users className="w-4 h-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">{driver.name}</span>
                </Command.Item>
              );
            })}
          </Command.Group>
        )}
      </Command.List>

      <div className="flex items-center gap-3 border-t px-3 py-2 text-xs text-muted-foreground">
        <span className="flex items-center gap-1"><kbd className="rounded border bg-muted px-1 font-sans">↑↓</kbd> navigate</span>
        <span className="flex items-center gap-1"><kbd className="rounded border bg-muted px-1 font-sans">↵</kbd> open</span>
        <span className="flex items-center gap-1"><kbd className="rounded border bg-muted px-1 font-sans">esc</kbd> close</span>
      </div>
    </Command>
    </Modal>
  );
}

/**
 * CommandPaletteTrigger — the magnifying-glass + "⌘K" chip mounted in the
 * shared top bar (AppShell). Clicking it opens the SAME palette instance via
 * the identical keydown path: it dispatches a synthetic ⌘K keydown rather than
 * lifting `open` state into AppShell, so the trigger and the shortcut stay in
 * exactly one code path.
 */
export function CommandPaletteTrigger() {
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  // "Ctrl" is the SSR-stable default; the true glyph is resolved post-hydration.
  const mod = mounted ? modKeyGlyph() : "Ctrl";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="secondary"
          onClick={() =>
            window.dispatchEvent(
              new KeyboardEvent("keydown", { key: "k", metaKey: true })
            )
          }
          aria-label="Open command palette"
          className="h-11 w-full justify-start gap-3 rounded-lg px-4 text-sm font-medium text-muted-foreground hover:text-foreground"
        >
          <MagnifyingGlass aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-left">
            Search loads, customers, drivers, and pages
          </span>
          <kbd className="hidden shrink-0 rounded-md bg-card px-2 py-1 font-sans text-3xs font-semibold lg:inline">
            {mod}K
          </kbd>
        </Button>
      </TooltipTrigger>
      <TooltipContent>Search ({mod}K)</TooltipContent>
    </Tooltip>
  );
}
