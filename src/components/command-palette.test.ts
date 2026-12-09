import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RecentEntry } from "@/lib/palette-recents";
import type { SearchResults } from "@/lib/hooks/use-search";

const state = vi.hoisted(() => ({
  term: "", role: "owner" as string | undefined, trips: false,
  pending: false, error: false, recents: [] as RecentEntry[],
  results: { loads: [], customers: [], drivers: [] } as SearchResults,
  selections: new Map<string, () => void>(), push: vi.fn(), persist: vi.fn(), filtering: true,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof React>();
  return { ...actual, useState: (initial: unknown) => [
    initial === false ? true : initial === "" ? state.term : Array.isArray(initial) ? state.recents : initial,
    vi.fn(),
  ] };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: state.push }) }));
vi.mock("antd", () => ({ Modal: ({ children }: React.PropsWithChildren) => children }));
vi.mock("@/lib/hooks/use-me", () => ({ useMe: () => ({ data: { role: state.role } }) }));
vi.mock("@/lib/hooks/use-trip-settings", () => ({ useTripSettings: () => ({ data: { tripsEnabled: state.trips } }) }));
vi.mock("@/lib/hooks/use-search", () => ({ useSearch: () => state }));
vi.mock("@/lib/palette-recents", () => ({ getRecents: () => state.recents, pushRecent: state.persist }));
vi.mock("@/components/kit/command", () => {
  const passthrough = ({ children }: React.PropsWithChildren) => children;
  return { Command: Object.assign(
    ({ children, shouldFilter }: React.PropsWithChildren<{ shouldFilter: boolean }>) => {
      state.filtering = shouldFilter;
      return children;
    }, {
      Input: () => null, List: passthrough,
      Group: ({ heading, children }: React.PropsWithChildren<{ heading: string }>) => React.createElement("section", null, heading, children),
      Item: ({ value, onSelect, children }: React.PropsWithChildren<{ value: string; onSelect: () => void }>) => {
        state.selections.set(value, onSelect);
        return React.createElement("div", null, children);
      },
    }),
  };
});

import { CommandPalette } from "./command-palette";
const render = () => renderToStaticMarkup(React.createElement(CommandPalette));
beforeEach(() => {
  Object.assign(state, { term: "", role: "owner", trips: false, pending: false, error: false, recents: [], results: { loads: [], customers: [], drivers: [] } });
  state.selections.clear();
  state.push.mockClear();
  state.persist.mockClear();
});

describe("command palette rendered search", () => {
  it("finds pages while typing and suppresses the empty message for local matches", () => {
    state.term = "  BILL  ";
    const html = render();
    expect(html).toContain("Billing");
    expect(html).not.toContain("No results found");
    expect(html).not.toContain("Create load");
    expect(state.filtering).toBe(false);
  });
  it("finds the sidebar label as well as the palette alias", () => {
    state.term = "contact book";
    expect(render()).toContain("Customers");
    expect(render()).not.toContain("No results found");
  });
  it("finds create aliases only for permitted roles", () => {
    state.term = "new load";
    expect(render()).toContain("Create load");
    state.role = "accountant";
    expect(render()).not.toContain("Create load");
    expect(render()).toContain("No results found");
  });
  it.each(["readonly", "dispatcher", "driver", undefined])("filters restricted pages for %s", (role) => {
    state.role = role;
    state.term = "drug";
    expect(render()).not.toContain("Drug &amp; Alcohol");
    expect(state.selections.size).toBe(0);
  });
  it("requires both the Trips feature flag and route permission", () => {
    state.term = "trips";
    expect(render()).toContain("No results found");
    state.trips = true;
    expect(render()).toContain("Trips");
    state.role = "readonly";
    expect(render()).toContain("No results found");
  });
  it("checks recent deep links using their pathname", () => {
    state.role = "readonly";
    state.recents = [{ href: "/reports?period=week", label: "Restricted report", kind: "page" }];
    expect(render()).not.toContain("Restricted report");
  });
  it("discards malformed and external recent URLs without breaking render", () => {
    state.recents = [
      { href: "/\\[", label: "Malformed", kind: "page" },
      { href: "/\\external.test", label: "External", kind: "page" },
      { href: "//external.test", label: "Protocol relative", kind: "page" },
    ];
    const html = render();
    expect(html).not.toContain("Malformed");
    expect(html).not.toContain("External");
    expect(html).not.toContain("Protocol relative");
    expect(html).toContain("Pages");
  });
  it("announces pending, failure and empty distinctly", () => {
    state.term = "zzzz";
    state.pending = true;
    expect(render()).toContain('role="status"');
    expect(render()).toContain("Searching…");
    expect(render()).not.toContain("No results found");
    state.pending = false;
    state.error = true;
    expect(render()).toContain('role="alert"');
    expect(render()).not.toContain("No results found");
    state.error = false;
    expect(render()).toContain("No results found");
  });
  it("retains server-ranked matches and navigates to the exact selected load", () => {
    state.term = "origin-only match";
    state.results.loads = [{ id: "load/2", loadNumber: "SAME", customerName: "Broker", origin: null, destination: null, status: "New" }];
    expect(render()).toContain("SAME");
    expect(state.filtering).toBe(false);
    vi.stubGlobal("window", { location: { origin: "https://example.test", pathname: "/" } });
    state.selections.get("load-load/2")!();
    expect(state.push).toHaveBeenCalledWith("/dispatch?q=SAME&load=load%2F2");
    vi.unstubAllGlobals();
  });
  it("passes trusted page destinations to the persistence boundary", () => {
    state.term = "billing";
    render();
    vi.stubGlobal("window", { location: { origin: "https://example.test", pathname: "/" } });
    state.selections.get("Billing")!();
    expect(state.persist).toHaveBeenCalledWith(
      { href: "/billing", label: "Billing", kind: "page" },
      expect.arrayContaining([{ href: "/settings", label: "Settings", searchText: "Settings", icon: expect.anything() }]),
    );
    vi.unstubAllGlobals();
  });
  it("publishes same-route selection to URL state listeners", () => {
    state.term = "load";
    state.results.loads = [{ id: "selected", loadNumber: "L1", customerName: "Broker", origin: null, destination: null, status: "New" }];
    const pushState = vi.fn();
    const dispatchEvent = vi.fn();
    vi.stubGlobal("PopStateEvent", Event);
    vi.stubGlobal("window", {
      location: { origin: "https://example.test", pathname: "/dispatch" },
      history: { state: { key: "existing" }, pushState }, dispatchEvent,
    });
    render();
    state.selections.get("load-selected")!();
    expect(pushState).toHaveBeenCalledWith({ key: "existing" }, "", "/dispatch?q=L1&load=selected");
    expect(dispatchEvent.mock.calls[0][0].type).toBe("popstate");
    expect(state.push).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

});
