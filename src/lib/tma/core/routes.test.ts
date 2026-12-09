import { describe, expect, it } from "vitest";
import {
  activeRootTab,
  canGoBack,
  currentRoute,
  initialNavState,
  isRootRoute,
  navReducer,
  parseStartParam,
  routeDefinition,
  TMA_ROUTES,
  TMA_TAB_ORDER,
  type NavState,
} from "@/lib/tma/core/routes";

describe("route registry", () => {
  it("gives every screen a definition keyed by its own id", () => {
    for (const [key, definition] of Object.entries(TMA_ROUTES)) {
      expect(definition.id).toBe(key);
      expect(definition.title.length).toBeGreaterThan(0);
    }
  });

  it("only lists root screens in the tab bar", () => {
    for (const id of TMA_TAB_ORDER) {
      expect(TMA_ROUTES[id].isRoot).toBe(true);
    }
  });

  it("marks capture as guarding unsaved work", () => {
    // The shell keys Telegram's closing confirmation off this flag, so losing
    // it would let a swipe discard a half-finished inspection.
    expect(TMA_ROUTES.capture.guardsUnsavedWork).toBe(true);
    expect(TMA_ROUTES.load.guardsUnsavedWork).toBeUndefined();
  });

  it("classifies sub-screens as non-root", () => {
    expect(isRootRoute({ screen: "today" })).toBe(true);
    expect(isRootRoute({ screen: "load", loadId: "l1" })).toBe(false);
    expect(routeDefinition({ screen: "capture", loadId: "l1", token: "t" }).title).toBe(
      "Inspection"
    );
  });
});

describe("parseStartParam", () => {
  it("routes load_<id> to that load", () => {
    expect(parseStartParam("load_abc123")).toEqual({ screen: "load", loadId: "abc123" });
  });

  it("keeps ids containing underscores intact", () => {
    expect(parseStartParam("load_cm_9k2_x")).toEqual({ screen: "load", loadId: "cm_9k2_x" });
  });

  it("routes the bare root payloads", () => {
    expect(parseStartParam("settlement")).toEqual({ screen: "settlement" });
    expect(parseStartParam("today")).toEqual({ screen: "today" });
    expect(parseStartParam("loads")).toEqual({ screen: "loads" });
  });

  it("returns null for anything unrecognised rather than guessing", () => {
    expect(parseStartParam(null)).toBeNull();
    expect(parseStartParam(undefined)).toBeNull();
    expect(parseStartParam("")).toBeNull();
    expect(parseStartParam("   ")).toBeNull();
    expect(parseStartParam("load_")).toBeNull();
    expect(parseStartParam("wat")).toBeNull();
    expect(parseStartParam(42 as unknown as string)).toBeNull();
  });
});

describe("navReducer", () => {
  const root: NavState = initialNavState();

  it("starts on Today with no back affordance", () => {
    expect(currentRoute(root)).toEqual({ screen: "today" });
    expect(canGoBack(root)).toBe(false);
  });

  it("pushes and pops a sub-screen", () => {
    const pushed = navReducer(root, { type: "push", route: { screen: "load", loadId: "l1" } });
    expect(currentRoute(pushed)).toEqual({ screen: "load", loadId: "l1" });
    expect(canGoBack(pushed)).toBe(true);

    const popped = navReducer(pushed, { type: "pop" });
    expect(currentRoute(popped)).toEqual({ screen: "today" });
    expect(canGoBack(popped)).toBe(false);
  });

  it("never empties the stack — back on a root screen is a no-op", () => {
    const popped = navReducer(root, { type: "pop" });
    expect(popped.stack).toHaveLength(1);
    expect(currentRoute(popped)).toEqual({ screen: "today" });
  });

  it("treats a tab press as replacing the stack, not deepening it", () => {
    // Tabs are peers. If selectRoot pushed, back from Settlement would land on
    // a load detail the driver navigated away from a minute ago.
    const deep = navReducer(
      navReducer(root, { type: "push", route: { screen: "load", loadId: "l1" } }),
      { type: "push", route: { screen: "capture", loadId: "l1", token: "t" } }
    );
    expect(deep.stack).toHaveLength(3);

    const switched = navReducer(deep, { type: "selectRoot", route: { screen: "settlement" } });
    expect(switched.stack).toHaveLength(1);
    expect(canGoBack(switched)).toBe(false);
  });

  it("resets for a deep link, discarding prior history", () => {
    const deep = navReducer(root, { type: "push", route: { screen: "load", loadId: "l1" } });
    const reset = navReducer(deep, { type: "reset", route: { screen: "load", loadId: "l9" } });
    expect(reset.stack).toEqual([{ screen: "load", loadId: "l9" }]);
  });

  it("ignores an unknown action rather than corrupting the stack", () => {
    const next = navReducer(root, { type: "nope" } as never);
    expect(next).toBe(root);
  });
});

describe("activeRootTab", () => {
  it("keeps the originating root lit while on a sub-screen", () => {
    const state = navReducer(
      { stack: [{ screen: "loads" }] },
      { type: "push", route: { screen: "load", loadId: "l1" } }
    );
    expect(activeRootTab(state)).toBe("loads");
  });

  it("reports the root itself when on one", () => {
    expect(activeRootTab(initialNavState())).toBe("today");
    expect(activeRootTab({ stack: [{ screen: "settlement" }] })).toBe("settlement");
  });

  it("returns null when the stack somehow holds no root", () => {
    expect(activeRootTab({ stack: [{ screen: "load", loadId: "l1" }] })).toBeNull();
  });
});
