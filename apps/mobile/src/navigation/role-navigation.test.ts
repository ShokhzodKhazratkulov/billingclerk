import { describe, expect, it } from 'vitest';
import { ROLE_TAB_LABELS } from '@/domain/roles';
import { APP_ROLES } from '@/domain/types';
import { mobileCapabilitiesForRole } from '@billingclerk/shared/mobile/capabilities';
import {
  canReportCodForRole,
  initialTabForRole,
  loadListRouteForRole,
  moneyAccessForRole,
  nativeTabsForRole,
  todayTitleForRole,
  visibleNativeTabs,
} from './role-navigation';

describe('role navigation contract', () => {
  it('exposes Phase 6 operations only to operations roles', () => {
    expect(visibleNativeTabs('owner')).toEqual([
      'today',
      'operations',
      'money',
      'team',
      'more',
    ]);
    expect(visibleNativeTabs('admin')).toEqual([
      'today',
      'operations',
      'money',
      'team',
      'more',
    ]);
    // The dispatcher's Dispatch (operations) and Loads tabs used to BOTH be
    // visible even though they render the identical `OperationsScreen` —
    // `loads.visible` now excludes every `operationsRole`, not just
    // owner/admin, so there is exactly one door to that screen.
    expect(visibleNativeTabs('dispatcher')).toEqual([
      'operations',
      'inbox',
      'team',
      'more',
    ]);
    expect(visibleNativeTabs('driver')).toEqual([
      'today',
      'loads',
      'inbox',
      'money',
      'more',
    ]);
    expect(visibleNativeTabs('accountant')).toEqual([
      'today',
      'loads',
      'money',
      'more',
    ]);
    expect(visibleNativeTabs('readonly')).toEqual(['today', 'loads', 'more']);
    for (const role of APP_ROLES) {
      expect(visibleNativeTabs(role).length).toBeLessThanOrEqual(5);
    }
  });

  it('shows Money to exactly the roles that have a money surface', () => {
    // Phase 7 shipped the surfaces and the Phase 6 gate passed on 2026-07-31,
    // so the tab is no longer hidden for everyone. Visibility and access come
    // from one rule; this pins which roles that rule admits.
    for (const role of APP_ROLES) {
      expect(nativeTabsForRole(role).money.visible).toBe(
        moneyAccessForRole(role) !== null
      );
    }
    expect(moneyAccessForRole('driver')).toBe('driver');
    for (const role of ['owner', 'admin', 'accountant'] as const)
      expect(moneyAccessForRole(role)).toBe('office');
    for (const role of ['dispatcher', 'readonly'] as const)
      expect(moneyAccessForRole(role)).toBeNull();
  });

  it('labels the money tab with the same word its screen header shows', () => {
    // The tab bar and the money stack header are two different files. When the
    // tab hardcoded its own word, a driver tapped "Earnings" and landed under a
    // header titled "Pay". Both now read ROLE_TAB_LABELS.
    for (const role of APP_ROLES) {
      expect(nativeTabsForRole(role).money.label).toBe(
        ROLE_TAB_LABELS[role].money
      );
    }
    expect(nativeTabsForRole('driver').money.label).toBe('Pay');
    expect(nativeTabsForRole('accountant').money.label).toBe('Billing');
    expect(nativeTabsForRole('owner').money.label).toBe('Money');
  });

  it('never shows a Money tab to a role the screen would refuse', () => {
    // The inverse of the old defect: a visible tab whose screen answers
    // "not available for your role" is a control that exists only to refuse you.
    for (const role of APP_ROLES) {
      if (nativeTabsForRole(role).money.visible) {
        expect(moneyAccessForRole(role)).not.toBeNull();
      }
    }
  });

  it('labels the Loads tab per role — Work for the driver, Loads for the office roles (A15)', () => {
    // A flat rename ("Work" everywhere, or "Loads" everywhere) reddens the
    // three role-specific assertions below even though the ROLE_TAB_LABELS
    // loop above would still pass a rename applied consistently on both
    // sides — the per-role literals are what actually falsify the labeling
    // rule, not just the "one authority" wiring.
    for (const role of APP_ROLES) {
      expect(nativeTabsForRole(role).loads.label).toBe(
        ROLE_TAB_LABELS[role].loads
      );
    }
    expect(nativeTabsForRole('driver').loads.label).toBe('Work');
    expect(nativeTabsForRole('dispatcher').loads.label).toBe('Loads');
    expect(nativeTabsForRole('accountant').loads.label).toBe('Loads');
    expect(nativeTabsForRole('readonly').loads.label).toBe('Loads');
  });

  it('the route segment stays "loads" regardless of the label — deep links depend on it', () => {
    // Renaming the LABEL must never touch the route key `loads` used by
    // `NativeTabRoute`, `visibleNativeTabs`, and every `loadsRoute`-style deep
    // link. Falsify this by renaming the label, not the property key.
    expect(visibleNativeTabs('driver')).toEqual([
      'today',
      'loads',
      'inbox',
      'money',
      'more',
    ]);
    expect(nativeTabsForRole('driver').loads.label).not.toBe('loads');
  });

  it('uses Overview for read-only without relabeling the underlying loads route', () => {
    expect(nativeTabsForRole('readonly').today.label).toBe('Overview');
    expect(nativeTabsForRole('readonly').loads.label).toBe('Loads');
  });

  it('uses task language for dispatcher and administrator operations tabs', () => {
    expect(nativeTabsForRole('dispatcher').operations.label).toBe('Dispatch');
    expect(nativeTabsForRole('dispatcher').team.label).toBe('Drivers');
    expect(nativeTabsForRole('admin').operations.label).toBe('Operations');
  });

  it('never sends a role to a load list on a tab that role cannot see', () => {
    for (const role of APP_ROLES) {
      const destination = loadListRouteForRole(role);
      expect(nativeTabsForRole(role)[destination].visible).toBe(true);
    }
  });

  it('routes owner and administrator to operations, not the hidden loads tab', () => {
    expect(loadListRouteForRole('owner')).toBe('operations');
    expect(loadListRouteForRole('admin')).toBe('operations');
    expect(loadListRouteForRole('driver')).toBe('loads');
  });
});

describe('initialTabForRole (M-38 cold-start redirect)', () => {
  it('lands every role on a tab that role can actually see', () => {
    // The inverse of the M-38 defect: a cold start that redirects to a HIDDEN
    // tab looks alive but strands the driver there with no way back.
    for (const role of APP_ROLES) {
      const initial = initialTabForRole(role);
      expect(nativeTabsForRole(role)[initial].visible).toBe(true);
    }
  });

  it('lands the dispatcher on Dispatch (operations), not the hidden Today tab', () => {
    // M-38: `index.tsx` hardcoded `/(tabs)/today`, and `today` is the one tab
    // `nativeTabsForRole` hides for a dispatcher — the fixed defect exactly.
    expect(nativeTabsForRole('dispatcher').today.visible).toBe(false);
    expect(initialTabForRole('dispatcher')).toBe('operations');
  });

  it('lands every other role on Today, the leftmost tab in the bar', () => {
    for (const role of APP_ROLES) {
      if (role === 'dispatcher') continue;
      expect(initialTabForRole(role)).toBe('today');
    }
  });

  it('follows the tab bar\'s actual left-to-right order, not object key order', () => {
    // `nativeTabsForRole`'s own key order is today/loads/operations/…, which
    // disagrees with `(tabs)/_layout.tsx`'s render order (today, operations,
    // loads, …). `initialTabForRole` must read the render order regardless.
    expect(nativeTabsForRole('dispatcher').today.visible).toBe(false);
    expect(nativeTabsForRole('dispatcher').operations.visible).toBe(true);
    expect(initialTabForRole('dispatcher')).toBe('operations');
  });
});

describe('a role never gets two tabs open onto the same screen module', () => {
  // `loads` and `operations` both render `OperationsScreen`; `today`
  // (non-driver) and `operations`/`loads` never render the same module.
  // Falsified once, for dispatcher, when `loads.visible` only excluded
  // owner/admin instead of every `operationsRole`.
  it('never shows both loads and operations at once', () => {
    for (const role of APP_ROLES) {
      const tabs = nativeTabsForRole(role);
      expect(tabs.loads.visible && tabs.operations.visible).toBe(false);
    }
  });

  it('gives the dispatcher exactly one door into the dispatch board', () => {
    expect(visibleNativeTabs('dispatcher')).toEqual([
      'operations',
      'inbox',
      'team',
      'more',
    ]);
  });
});

describe('todayTitleForRole', () => {
  it('reads "Overview" for read-only and "Today" for every other role', () => {
    for (const role of APP_ROLES) {
      expect(todayTitleForRole(role)).toBe(role === 'readonly' ? 'Overview' : 'Today');
    }
  });

  it('is the SAME word `nativeTabsForRole` puts on the Today tab', () => {
    for (const role of APP_ROLES) {
      expect(nativeTabsForRole(role).today.label).toBe(todayTitleForRole(role));
    }
  });
});

describe('the money tab never disagrees with the server', () => {
  // C-2 is this repo's top defect class: a guard that is drawn but not
  // enforced. The tab is CLIENT-side, so on its own it proves nothing. The
  // server is the real gate — `mobileCapabilitiesForRole` decides who the
  // finance routes answer. These pin the two together so a future edit to
  // either side fails here instead of shipping a tab that 403s, or hiding a
  // surface the API would happily serve.
  it('shows the office money surface to exactly the roles the API grants money.view', () => {
    for (const role of APP_ROLES) {
      const serverGrantsMoney =
        mobileCapabilitiesForRole(role).includes('money.view');
      expect(moneyAccessForRole(role) === 'office').toBe(serverGrantsMoney);
    }
  });

  it('gives a driver the earnings surface the API scopes to their own statement', () => {
    expect(mobileCapabilitiesForRole('driver')).toContain('settlements.view.own');
    expect(moneyAccessForRole('driver')).toBe('driver');
    // A driver must never reach the org books.
    expect(mobileCapabilitiesForRole('driver')).not.toContain('money.view');
  });

  it('hides the tab from every role the API would refuse outright', () => {
    for (const role of APP_ROLES) {
      const caps = mobileCapabilitiesForRole(role);
      const hasAnyMoneySurface =
        caps.includes('money.view') || caps.includes('settlements.view.own');
      expect(nativeTabsForRole(role).money.visible).toBe(hasAnyMoneySurface);
    }
  });

  it('offers the COD report to exactly the roles its GET admits', () => {
    // The server gate on /finance/loads/[loadId]/cod-report GET is
    // `cod.report || money.manage || money.view`. The load-detail action draws
    // from canReportCodForRole; if either side moves, this fails instead of
    // shipping a control that 403s or hiding one the API would serve.
    for (const role of APP_ROLES) {
      const caps = mobileCapabilitiesForRole(role);
      const serverAdmits =
        caps.includes('cod.report') ||
        caps.includes('money.manage') ||
        caps.includes('money.view');
      expect(canReportCodForRole(role)).toBe(serverAdmits);
    }
    expect(canReportCodForRole('driver')).toBe(true);
    expect(canReportCodForRole('dispatcher')).toBe(false);
    expect(canReportCodForRole('readonly')).toBe(false);
  });

  it('backs the office Expenses action with the approve capability', () => {
    // OfficeMoneyScreen renders for exactly the roles moneyAccessForRole calls
    // 'office', and it now links to /finance/expenses. The expenses GET admits
    // `expenses.approve || expenses.submit`; every office role must hold
    // approve or the action is a control that exists only to 403.
    for (const role of APP_ROLES) {
      if (moneyAccessForRole(role) === 'office') {
        expect(mobileCapabilitiesForRole(role)).toContain('expenses.approve');
      }
    }
  });

  it('gives a driver the expense-submission capability the form relies on', () => {
    // The expenses screen draws its submit form from the server's `canSubmit`
    // flag, which is `expenses.submit`. The driver is the primary user; losing
    // the capability silently turns the entry point into a dead-end list.
    expect(mobileCapabilitiesForRole('driver')).toContain('expenses.submit');
    expect(mobileCapabilitiesForRole('dispatcher')).not.toContain(
      'expenses.submit'
    );
  });
});
