/**
 * Declarative route registry — the single description of every screen.
 *
 * Pure TypeScript: no React, no DOM, no Telegram. The shell interprets this
 * registry to render screens and drive back navigation; React Navigation can
 * interpret the SAME registry under React Native without the screens changing.
 *
 * Deep links target the registry rather than being parsed ad hoc inside
 * components, so there is exactly one place that knows what `load_abc123`
 * means.
 */

export type TmaScreenId = "today" | "loads" | "load" | "capture" | "settlement" | "profile";

/** A screen instance: which screen, plus its validated params. */
export type TmaRoute =
  | { screen: "today" }
  | { screen: "loads" }
  | { screen: "load"; loadId: string }
  | { screen: "capture"; loadId: string; token: string }
  | { screen: "settlement" }
  | { screen: "profile" };

export interface TmaRouteDefinition {
  id: TmaScreenId;
  /** Shown in the shell header where the screen has one. */
  title: string;
  /**
   * Root screens are reachable from the tab bar and never show a back
   * affordance. Sub-screens push onto the stack and always do.
   */
  isRoot: boolean;
  /**
   * Whether the screen holds unsaved work. The shell turns Telegram's closing
   * confirmation on for these, so a stray swipe cannot discard a half-finished
   * inspection.
   */
  guardsUnsavedWork?: boolean;
}

export const TMA_ROUTES: Record<TmaScreenId, TmaRouteDefinition> = {
  today: { id: "today", title: "Today", isRoot: true },
  loads: { id: "loads", title: "My loads", isRoot: true },
  load: { id: "load", title: "Load", isRoot: false },
  capture: { id: "capture", title: "Inspection", isRoot: false, guardsUnsavedWork: true },
  settlement: { id: "settlement", title: "Settlement", isRoot: true },
  profile: { id: "profile", title: "Profile", isRoot: true },
};

/** Tab bar order. Only root screens may appear here — enforced by test. */
export const TMA_TAB_ORDER: readonly TmaScreenId[] = ["today", "loads", "settlement", "profile"];

export function routeDefinition(route: TmaRoute): TmaRouteDefinition {
  return TMA_ROUTES[route.screen];
}

export function isRootRoute(route: TmaRoute): boolean {
  return routeDefinition(route).isRoot;
}

// ── Deep links ───────────────────────────────────────────────────────────────

/**
 * Parse a Telegram `startapp` payload into a route.
 *
 * Grammar, deliberately small:
 *   load_<id>        → that load's detail
 *   settlement       → the settlement screen
 *   today | loads    → the corresponding root
 *
 * Unknown or malformed payloads resolve to null so the caller falls back to the
 * default screen. This value is NEVER trusted for auth — only initData is
 * validated server-side — so an unparseable payload is a navigation miss, not a
 * security event.
 */
export function parseStartParam(raw: string | null | undefined): TmaRoute | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value) return null;

  const loadMatch = /^load_(.+)$/.exec(value);
  if (loadMatch) {
    const loadId = loadMatch[1].trim();
    return loadId ? { screen: "load", loadId } : null;
  }

  if (value === "settlement") return { screen: "settlement" };
  if (value === "today") return { screen: "today" };
  if (value === "loads") return { screen: "loads" };

  return null;
}

// ── Navigation stack ─────────────────────────────────────────────────────────

/**
 * The screen stack as a pure reducer. React (and later React Navigation)
 * subscribes to it; no navigation state lives inside components.
 *
 * Invariant: the stack is never empty. Popping the last entry is a no-op rather
 * than an error, because a driver pressing back on the root screen should stay
 * where they are, not crash into an undefined screen.
 */
export interface NavState {
  stack: TmaRoute[];
}

export type NavAction =
  | { type: "push"; route: TmaRoute }
  | { type: "pop" }
  /** Switch root screens (tab press): resets the stack rather than deepening it. */
  | { type: "selectRoot"; route: TmaRoute }
  /** Jump straight to a route from a deep link, discarding history. */
  | { type: "reset"; route: TmaRoute };

export function initialNavState(route: TmaRoute = { screen: "today" }): NavState {
  return { stack: [route] };
}

export function navReducer(state: NavState, action: NavAction): NavState {
  switch (action.type) {
    case "push":
      return { stack: [...state.stack, action.route] };
    case "pop":
      // Never empty the stack — back on a root screen is a no-op.
      return state.stack.length > 1
        ? { stack: state.stack.slice(0, -1) }
        : state;
    case "selectRoot":
      // A tab press replaces the whole stack: tabs are peers, not ancestors, so
      // pressing one must not leave a sub-screen underneath to fall back to.
      return { stack: [action.route] };
    case "reset":
      return { stack: [action.route] };
    default:
      return state;
  }
}

export function currentRoute(state: NavState): TmaRoute {
  return state.stack[state.stack.length - 1];
}

/** True when back navigation has somewhere to go. Drives whether the shell
 *  shows the host BackButton. */
export function canGoBack(state: NavState): boolean {
  return state.stack.length > 1;
}

/** The root screen currently highlighted in the tab bar. A sub-screen keeps its
 *  originating root lit rather than clearing the whole bar. */
export function activeRootTab(state: NavState): TmaScreenId | null {
  for (let index = state.stack.length - 1; index >= 0; index -= 1) {
    const route = state.stack[index];
    if (TMA_ROUTES[route.screen].isRoot) return route.screen;
  }
  return null;
}
