import { loadsCountLabel } from './operations-queue-contract';
import { formatDateUTC, readableStatus, shortLocation } from '@/domain/format';
import type { TodayModel } from '@/domain/today';
import type { AppRole, DashboardMetric, MobileLoad } from '@/domain/types';

/**
 * Pure presentation contract for `operations-today-screen.tsx` (composition
 * rebuild, spec §9). The screen owns rendering only; every decision about
 * the focus card's three lines, which loads the "Loads" section shows and in
 * what order, how the accountant's two ledger rows are shaped, and the
 * section's count copy lives here so it can be tested without a simulator.
 */

/** Handles both a bare count ("4", "0") and formatted money ("$5,760", "$0"). */
function hasPositiveMagnitude(value: string): boolean {
  const digits = value.replace(/[^0-9]/g, '');
  return digits !== '' && Number(digits) > 0;
}

/**
 * The "Loads" section detail: an honest total, not a "shown of total" claim.
 * The old label read "4 of 5" and pointed at the exact same four rows the
 * screen already draws — the "All loads" row directly below already carries
 * the rest, so the count is simplest read as what exists, not what is cut
 * off here.
 */
export function loadsSectionMeta(totalLoads: number): string {
  return loadsCountLabel(totalLoads);
}

/** 0 for a load carrying a real exception, 1 otherwise — an at-risk load
 *  always sorts ahead of an ordinary one (spec §9: "At risk first"). */
function riskRank(load: MobileLoad): 0 | 1 {
  return load.delayReason ? 0 : 1;
}

/**
 * The first `limit` loads for the "Loads" section — AT RISK FIRST, then the
 * rest in their original order (a stable sort; nothing else about `loads`'
 * ordering is disturbed). Returns the loads themselves rather than a
 * screen-local row shape: the screen renders them with `LoadVehicleRow`, the
 * SAME row grammar Dispatch/Work uses (`load-row-contract.ts`), so Today and
 * Dispatch never again describe the same load two different ways.
 */
export function todayLoadRows(
  loads: readonly MobileLoad[],
  limit: number
): MobileLoad[] {
  const ordered = [...loads].sort((a, b) => riskRank(a) - riskRank(b));
  return ordered.slice(0, limit);
}

export interface FocusCardModel {
  /** The reason a human would act on this load, or the plain status when
   *  there is nothing wrong with it — never the load number (that lives in
   *  `title` only; repeating it here was one of two duplicate slots). */
  eyebrow: string;
  /** Decision verb + load number + route, e.g. "Review BC-10476 · Baltimore,
   *  MD → Charlotte, NC". Read-only reads "View"; every other office role
   *  reads "Review" — the same two words `domain/today.ts` already uses. */
  title: string;
  /** The deciding fact: the delay reason and since when, or the plain
   *  status and route when nothing is wrong. */
  meta: string;
  loadId: string | null;
}

/**
 * The Today focus card's three lines, built directly from the SELECTED
 * load — `action.loadId` names which one, `domain/today.ts` still owns that
 * choice — rather than from `TodayAction`'s own `title`/`detail`, which put
 * the load number in the overline AND the title (two of three slots) and
 * ended in a fake "Open →" button the whole card already was the target for.
 */
export function focusCardModel(
  role: AppRole,
  action: TodayModel['action'],
  loads: readonly MobileLoad[]
): FocusCardModel {
  const load = action.loadId
    ? (loads.find((item) => item.id === action.loadId) ?? null)
    : null;

  if (!load) {
    return { eyebrow: 'Next', title: action.title, meta: action.detail, loadId: null };
  }

  const verb = role === 'readonly' ? 'View' : 'Review';
  const route = `${shortLocation(load.origin)} → ${shortLocation(load.destination)}`;
  const atRisk = Boolean(load.delayReason);

  return {
    eyebrow: atRisk ? 'At risk' : readableStatus(load.status),
    title: `${verb} ${load.loadNumber ?? 'load'} · ${route}`,
    meta: atRisk
      ? `${load.delayReason} since ${formatDateUTC(load.pickupDate)}`
      : `${readableStatus(load.status)} · ${route}`,
    loadId: load.id,
  };
}

export interface LedgerRow {
  key: string;
  label: string;
  value: string;
  /** True only when this row is the one thing actually actionable right now
   *  — money never recolours by another row's state, and never by a fixed
   *  dot (amber-rationing follow-up: Overdue and COD due used to both read
   *  amber, so neither read as the exception). */
  warn: boolean;
}

const ACCOUNTANT_LEDGER_KEYS = ['accountant.overdueValue', 'accountant.cod'] as const;

/**
 * The accountant's Today ledger (spec §9 + §4 amber rationing): exactly two
 * rows — Overdue, COD due. Overdue is amber whenever its own figure is
 * positive: an invoice already past its due date is actionable the moment it
 * exists. COD due is amber only once a load has actually been delivered and
 * the cash has not shown up — the collection point (delivery) already
 * happened, read off the load's own SERVER-set `status`, never a client-side
 * `new Date()` comparison against a due date (the same discipline
 * `office-money-contract.ts`'s `oldestOverdue` documents: no re-deriving a
 * staleness fact the server already knows). Before delivery, COD due is real
 * money to expect, not yet something to chase.
 */
export function accountantLedgerRows(
  metrics: readonly DashboardMetric[],
  loads: readonly MobileLoad[]
): LedgerRow[] {
  const codActionable = loads.some(
    (load) => load.isCod && load.status === 'Delivered' && (load.codAmountCents ?? 0) > 0
  );
  return ACCOUNTANT_LEDGER_KEYS.flatMap((key) => {
    const metric = metrics.find((item) => item.key === key);
    if (!metric) return [];
    const warn =
      key === 'accountant.cod' ? codActionable : hasPositiveMagnitude(metric.value);
    return [
      {
        key: metric.key,
        label: metric.shortLabel,
        value: metric.value,
        warn,
      },
    ];
  });
}
