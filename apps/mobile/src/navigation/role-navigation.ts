import { ROLE_TAB_LABELS } from '@/domain/roles';
import type { AppRole } from '@/domain/types';

export type NativeTabRoute =
  | 'today'
  | 'loads'
  | 'operations'
  | 'inbox'
  | 'money'
  | 'team'
  | 'more';

export interface NativeTabDefinition {
  label: string;
  visible: boolean;
}

/**
 * Which money surface a role is entitled to, or null for no access.
 *
 * ONE rule, consumed by both the tab visibility below and `MoneyScreen`. They
 * used to be independent: the screen granted office access to owner, admin and
 * accountant while the tab was hidden for everyone. Deriving both from here is
 * what stops a role from getting a tab it cannot use, or access it cannot reach.
 *
 * `null` still renders the screen's honest no-access card rather than nothing —
 * the tab is hidden, but a deep link can still land on the route.
 */
export function moneyAccessForRole(role: AppRole): 'driver' | 'office' | null {
  if (role === 'driver') return 'driver';
  if (role === 'owner' || role === 'admin' || role === 'accountant') {
    return 'office';
  }
  return null;
}

/**
 * Who may open the COD field report: the driver (files it) and money roles
 * (review it). Mirrors the server's GET gate on
 * `/api/mobile/v1/finance/loads/[loadId]/cod-report` — `cod.report` for the
 * driver, `money.manage`/`money.view` for owner, admin and accountant — which
 * refuses everyone else regardless of what the client draws. This mirror only
 * keeps a dispatcher from tapping into a guaranteed 403.
 */
export function canReportCodForRole(role: AppRole): boolean {
  return role === 'driver' || moneyAccessForRole(role) === 'office';
}

/** The Today tab's word — and `operations-today-screen.tsx`'s own H1, so the
 *  two can never disagree. Read-only's tab said "Overview" while the
 *  screen's H1 stayed a hardcoded "Today"; deriving both from one function
 *  is what stops that drift. */
export function todayTitleForRole(role: AppRole): string {
  return role === 'readonly' ? 'Overview' : 'Today';
}

export function nativeTabsForRole(
  role: AppRole
): Readonly<Record<NativeTabRoute, NativeTabDefinition>> {
  const operationsRole =
    role === 'owner' || role === 'admin' || role === 'dispatcher';
  return {
    today: {
      label: todayTitleForRole(role),
      visible: role !== 'dispatcher',
    },
    loads: {
      // Label comes from ROLE_TAB_LABELS, same rule as `money` below: the
      // driver asks "what do I still have to do" and reads "Work"; every
      // other role that can see this tab still reads "Loads". The route
      // segment (`loads`) and the screen it opens are unchanged either way —
      // only the word on the tab moves.
      label: ROLE_TAB_LABELS[role].loads,
      // `loads` and `operations` both render `OperationsScreen` — the SAME
      // component — so a dispatcher (already `operationsRole`) used to see
      // both "Dispatch" and "Loads" tabs open the identical screen. Hiding
      // `loads` for every `operationsRole`, not just owner/admin, is what
      // keeps one screen from getting two doors.
      visible: !operationsRole,
    },
    operations: {
      label: role === 'admin' ? 'Operations' : 'Dispatch',
      visible: operationsRole,
    },
    inbox: {
      label: 'Inbox',
      // Owner/admin already have five higher-frequency native destinations.
      // Messages remain available under More and via notification deep links;
      // keeping a sixth trigger makes iOS collapse/overflow the tab bar.
      visible: role === 'dispatcher' || role === 'driver',
    },
    money: {
      // Label comes from ROLE_TAB_LABELS because that is what the money stack
      // header already renders. Hardcoding a second word here put "Earnings" on
      // a driver's tab above a screen titled "Pay". One authority, one word.
      label: ROLE_TAB_LABELS[role].money,
      visible: moneyAccessForRole(role) !== null,
    },
    team: {
      label: role === 'dispatcher' ? 'Drivers' : 'Team',
      visible: operationsRole,
    },
    more: { label: 'More', visible: true },
  };
}

export function visibleNativeTabs(role: AppRole): NativeTabRoute[] {
  const tabs = nativeTabsForRole(role);
  return (Object.keys(tabs) as NativeTabRoute[]).filter((route) => tabs[route].visible);
}

/**
 * The exact left-to-right order `(tabs)/_layout.tsx` renders its
 * `NativeTabs.Trigger` elements in. `nativeTabsForRole`'s object key order
 * (today, loads, operations, …) does not match — `loads` renders AFTER
 * `operations` on screen — so a cold-start redirect that walked the object's
 * own keys could land a role on a tab that is not actually first.
 */
const TAB_BAR_ORDER: NativeTabRoute[] = [
  'today',
  'operations',
  'loads',
  'inbox',
  'money',
  'team',
  'more',
];

/**
 * Where `index.tsx` should redirect a freshly signed-in role.
 *
 * M-38: the cold-start route was hardcoded to `/(tabs)/today`, but a
 * dispatcher's `today` tab is hidden (`nativeTabsForRole` above) — that role
 * landed on a tab it could never navigate back to once it left. The fix reads
 * the same visibility rule the tab bar itself renders from, so the two can
 * never drift: whichever tab is first in `TAB_BAR_ORDER` AND visible for this
 * role is where a cold start lands.
 *
 * Every role currently has `today` visible except `dispatcher`, who lands on
 * `operations` (rendered as "Dispatch") instead — the tab immediately to
 * `today`'s right, and the first one a dispatcher can actually see.
 */
export function initialTabForRole(role: AppRole): NativeTabRoute {
  const tabs = nativeTabsForRole(role);
  const firstVisible = TAB_BAR_ORDER.find((route) => tabs[route].visible);
  // `more` is visible for every role (see `nativeTabsForRole` above), so this
  // is unreachable — but a hard fallback beats a redirect to `undefined`.
  return firstVisible ?? 'more';
}

/**
 * The tab a role should land on when a screen offers "see the full load list".
 *
 * Owner and administrator do NOT get the `loads` tab — their load list is the
 * operations/dispatch board. Routing them to `loads` pushes to a hidden tab,
 * which is a silent no-op, so the control looks alive but does nothing.
 * Deriving the destination from the same visibility rules that hide the tab
 * keeps the two from drifting apart.
 */
export function loadListRouteForRole(
  role: AppRole
): 'loads' | 'operations' | 'today' {
  const tabs = nativeTabsForRole(role);
  if (tabs.loads.visible) return 'loads';
  if (tabs.operations.visible) return 'operations';
  return 'today';
}
