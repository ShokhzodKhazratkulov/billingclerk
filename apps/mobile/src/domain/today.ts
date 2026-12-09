import { cents, formatMoney } from './format';
import { activeLoadsInRouteOrder, isActiveLoad } from './load-scope';
import type {
  AppRole,
  Cents,
  DashboardMetric,
  MobileLoad,
} from './types';

interface TodayAction {
  title: string;
  detail: string;
  loadId: string | null;
  /** The identity anchor's overline (composition rebuild, spec §9): the
   *  load number when there is a load to act on, else null so the screen
   *  falls back to "Next". Never a role-flavored word ("NEXT DECISION",
   *  "NEXT FINANCIAL CHECK") — one grammar for every office role. */
  loadNumber: string | null;
}

export interface TodayModel {
  action: TodayAction;
  metrics: DashboardMetric[];
}

function sumCents(values: readonly (Cents | null)[]): Cents {
  let total = 0;
  for (const value of values) {
    if (value === null) continue;
    total += value;
    if (!Number.isSafeInteger(total)) {
      throw new Error('Money total must remain integer cents.');
    }
  }
  return cents(total);
}

function nextLoad(role: AppRole, loads: readonly MobileLoad[]): MobileLoad | null {
  // Route order, not arrival order, and Cancelled work is never "next".
  const active = activeLoadsInRouteOrder(loads);
  const fallback = loads.find(isActiveLoad) ?? null;
  if (role === 'driver') return active[0] ?? fallback;
  return active.find((load) => load.delayReason !== null) ?? active[0] ?? fallback;
}

function actionFor(role: AppRole, loads: readonly MobileLoad[]): TodayAction {
  const load = nextLoad(role, loads);
  if (!load) {
    return {
      title: 'Open loads',
      detail: 'No loads are currently visible in this account',
      loadId: null,
      loadNumber: null,
    };
  }

  const number = load.loadNumber ?? 'unnumbered load';
  const prefix =
    role === 'driver'
      ? 'Open next load'
      : role === 'readonly'
        ? 'View load'
        : 'Review load';

  return {
    title: `${prefix} ${number}`,
    detail: `${load.origin} to ${load.destination}${
      load.delayReason ? ` · ${load.delayReason}` : ` · ${load.status}`
    }`,
    loadId: load.id,
    loadNumber: load.loadNumber ?? null,
  };
}

function operationalMetrics(loads: readonly MobileLoad[]): DashboardMetric[] {
  const active = loads.filter(isActiveLoad).length;
  // A cancelled load cannot be at risk; there is nothing left to deliver.
  const atRisk = loads.filter(
    (load) => isActiveLoad(load) && load.delayReason !== null
  ).length;
  const delivered = loads.filter((load) => load.status === 'Delivered').length;

  return [
    {
      key: 'ops.activeLoads',
      label: 'Active loads',
      shortLabel: 'Active',
      value: String(active),
      detail: 'Current visible scope',
      tone: 'info',
    },
    {
      key: 'ops.atRisk',
      label: 'At risk',
      shortLabel: 'At risk',
      value: String(atRisk),
      detail: 'Loads with an exception',
      tone: atRisk > 0 ? 'warning' : 'default',
    },
    {
      key: 'ops.delivered',
      label: 'Delivered',
      shortLabel: 'Delivered',
      value: String(delivered),
      detail: 'Current visible scope',
      tone: 'success',
    },
    {
      key: 'ops.visibleLoads',
      label: 'Visible loads',
      shortLabel: 'Visible',
      value: String(loads.length),
      detail: 'From the mobile loads API',
      tone: 'default',
    },
  ];
}

function accountantMetrics(loads: readonly MobileLoad[]): DashboardMetric[] {
  const readyToInvoice = loads.filter(
    (load) => load.status === 'Delivered' && load.invoiceStatus === 'Pending'
  ).length;
  const gross = sumCents(loads.map((load) => load.grossRateCents));
  const overdue = sumCents(
    loads
      .filter((load) => load.invoiceStatus === 'Overdue')
      .map((load) => load.grossRateCents)
  );
  const cod = sumCents(loads.map((load) => load.codAmountCents));

  return [
    {
      key: 'accountant.readyToInvoice',
      label: 'Ready to invoice',
      shortLabel: 'To invoice',
      value: String(readyToInvoice),
      detail: 'Delivered and pending',
      tone: 'info',
    },
    {
      key: 'accountant.grossValue',
      label: 'Visible load value',
      shortLabel: 'Load value',
      value: formatMoney(gross),
      detail: 'Current visible scope',
      tone: 'success',
    },
    {
      key: 'accountant.overdueValue',
      label: 'Overdue value',
      shortLabel: 'Overdue',
      value: formatMoney(overdue),
      detail: 'Invoice status: overdue',
      tone: overdue > 0 ? 'danger' : 'default',
    },
    {
      key: 'accountant.cod',
      label: 'COD value',
      shortLabel: 'COD due',
      value: formatMoney(cod),
      detail: 'Current visible scope',
      tone: cod > 0 ? 'warning' : 'default',
    },
  ];
}

function driverMetrics(loads: readonly MobileLoad[]): DashboardMetric[] {
  // Scope every driver number to work that is actually still live. Summing
  // across all loads counted Delivered and Cancelled pay and COD as if the
  // driver still owed or was owed them.
  const activeLoads = loads.filter(isActiveLoad);
  const active = activeLoads.length;
  const pay = sumCents(activeLoads.map((load) => load.driverPayCents));
  const cod = sumCents(activeLoads.map((load) => load.codAmountCents));

  return [
    {
      key: 'driver.activeLoads',
      label: 'Active loads',
      shortLabel: 'Active loads',
      value: String(active),
      detail: 'Assigned to this driver',
      tone: 'info',
    },
    {
      // These three now count ACTIVE loads only, so the copy has to say so.
      // "Visible" was true when the sums covered everything the API returned,
      // which includes delivered and cancelled work; it would now overclaim.
      // None of these is an earnings figure — settled pay lives in Earnings.
      key: 'driver.pay',
      label: 'Active load pay',
      shortLabel: 'Active pay',
      value: formatMoney(pay),
      detail: 'Active loads, not settled pay',
      tone: 'success',
    },
    {
      key: 'driver.cod',
      label: 'COD value',
      shortLabel: 'COD due',
      value: formatMoney(cod),
      detail: 'Active loads only',
      tone: cod > 0 ? 'warning' : 'default',
    },
    // `driver.inspectionsStarted` was here and is deliberately gone. It counted
    // `load.inspection !== null`, which is true after the FIRST PHOTO — so it
    // reported a car as inspected when the driver had taken one picture of it,
    // the same proxy-read-as-proof shape as C-31. Nothing rendered it, so
    // re-deriving it from `stopAccountability` would have been building a
    // number for no reader. It comes back with a surface that needs it.
  ];
}

export function todayModel(
  role: AppRole,
  loads: readonly MobileLoad[]
): TodayModel {
  return {
    action: actionFor(role, loads),
    metrics:
      role === 'driver'
        ? driverMetrics(loads)
        : role === 'accountant'
          ? accountantMetrics(loads)
          : operationalMetrics(loads),
  };
}
