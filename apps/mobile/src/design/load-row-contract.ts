/**
 * Pure row-shaping for the Dispatch/Work list (`LoadVehicleRow` in
 * `operational-components.tsx`). Zero React import, so the whole grammar —
 * title, meta line, and the one allowed exception word — is asserted in node
 * without a renderer.
 *
 * Composition spec §2: a load row is one line of route identity, one muted
 * meta line prefixed by AT MOST one amber exception word, and a trailing
 * tabular amount. Nothing here invents a category for a delay reason: the
 * office's text is carried verbatim as `exceptionDetail` (what the row
 * announces), and the short amber word is either that same text, a form from
 * the reviewed `EXCEPTION_SHORT_FORMS` table, or the generic "At risk" — never
 * a sentence machine-clipped into a claim nobody made (C-31: no fabricated
 * signal).
 */
import { formatMoney, readableStatus, shortLocation } from '@/domain/format';
import type { Cents, MobileLoad } from '@/domain/types';

export interface LoadRowModel {
  title: string;
  meta: string;
  /** At most two words, amber, drawn as the meta line's prefix (spec §2). */
  exceptionWord: string | null;
  /** The office's verbatim reason — what the row ANNOUNCES, never clipped. */
  exceptionDetail: string | null;
  money: string;
}

const MONTH_ABBREV = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

function dayParts(iso: string | null): { month: number; day: number } | null {
  const match = iso?.match(/^\d{4}-(\d{2})-(\d{2})/);
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return { month, day };
}

/**
 * "Jul 24–25" (same month), "Jul 30 – Aug 2" (crosses a month), a single
 * date when only one side is known, or null when neither is. Parses the
 * day-string prefix directly — no `Date` construction — so a UTC pickup and
 * a UTC delivery never drift a day from the office's own record, matching
 * `formatMonthRange`'s convention in the shared date-utils.
 */
export function loadDateRange(
  pickupIso: string | null,
  deliveryIso: string | null
): string | null {
  const pickup = dayParts(pickupIso);
  const delivery = dayParts(deliveryIso);
  if (pickup && delivery) {
    if (pickup.month === delivery.month) {
      return `${MONTH_ABBREV[pickup.month - 1]} ${pickup.day}–${delivery.day}`;
    }
    return `${MONTH_ABBREV[pickup.month - 1]} ${pickup.day} – ${MONTH_ABBREV[delivery.month - 1]} ${delivery.day}`;
  }
  const only = pickup ?? delivery;
  return only ? `${MONTH_ABBREV[only.month - 1]} ${only.day}` : null;
}

/**
 * The one exception REASON a row carries, or null: the office's own words,
 * verbatim, never recategorized into a phrase this app invented (C-31). This
 * is what the row announces to a screen reader and what a detail screen
 * shows; `shortExceptionWord` below is the only thing that shortens it, and
 * only through a reviewed table. COD is the fallback: real, boolean, and
 * unresolved until the load is delivered.
 */
export function loadExceptionWord(
  load: Pick<MobileLoad, 'delayReason' | 'isCod' | 'status'>
): string | null {
  if (load.delayReason) return load.delayReason;
  if (load.isCod && load.status !== 'Delivered') return 'COD due';
  return null;
}

/** Spec §2: the row's amber flag is ONE word — two at the very most. */
export const EXCEPTION_WORD_BUDGET = 2;

/**
 * The reviewed short forms. A long office reason ("Auction release pending")
 * printed in the row's amber slot pushed the deciding fact — the route — out
 * of the title ("BC-10476 · Baltimore, M…" on `owner__dispatch-all-filter__
 * light.png`). Shortening is therefore a LAYOUT decision, and it is made
 * HERE, once, from a table a human wrote and reviewed — not by truncating a
 * sentence at render time, which is how a row invents a status nobody said.
 *
 * Keys are compared case-insensitively on trimmed text. Anything not in the
 * table and longer than the budget falls back to "At risk" — the app's
 * existing word for "this load carries a delay reason"
 * (`load-detail-contract.ts`), a category we already show, not a paraphrase
 * of words we were given. The full reason always survives on the row model
 * as `exceptionDetail`.
 */
export const EXCEPTION_SHORT_FORMS: Readonly<Record<string, string>> = {
  'auction release pending': 'Auction hold',
  'auction release hold': 'Auction hold',
  'awaiting auction release': 'Auction hold',
  'awaiting release': 'Auction hold',
  'customer not ready': 'Not ready',
  'dealer closed': 'Dealer closed',
  'mechanical breakdown': 'Breakdown',
  'weather delay': 'Weather',
  'title not available': 'No title',
  'keys not available': 'No keys',
  'vehicle not ready': 'Not ready',
};

/** The generic category for a reason too long to show and not in the table. */
export const GENERIC_EXCEPTION_WORD = 'At risk';

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * The at-most-two-word form of an exception reason, for the row's amber slot.
 * Never widens beyond the budget, so the row's title can never lose a city to
 * it again.
 */
export function shortExceptionWord(reason: string | null): string | null {
  if (!reason) return null;
  const trimmed = reason.trim();
  if (!trimmed) return null;
  const mapped = EXCEPTION_SHORT_FORMS[trimmed.toLowerCase()];
  if (mapped) return mapped;
  if (wordCount(trimmed) <= EXCEPTION_WORD_BUDGET) return trimmed;
  return GENERIC_EXCEPTION_WORD;
}

function vehicleLabel(load: Pick<MobileLoad, 'vehicleInfo' | 'vehicles'>): string {
  if (load.vehicleInfo) return load.vehicleInfo;
  const count = load.vehicles.length || 1;
  return `${count} vehicle${count === 1 ? '' : 's'}`;
}

/**
 * Builds the flat row's title, meta line, exception word and trailing
 * amount from one load. `nextAction` (driver's Work list only — "what to do
 * next" on this specific load) rides at the end of the meta line rather than
 * its own coloured band; it is supplementary context, not an exception.
 */
export function loadRowModel(
  load: MobileLoad,
  options: { money: Cents | null; nextAction?: string | null; showDriver: boolean }
): LoadRowModel {
  const title = `${load.loadNumber ?? 'Unnumbered'} · ${shortLocation(load.origin)} → ${shortLocation(load.destination)}`;
  const metaParts = [readableStatus(load.status), vehicleLabel(load)];
  if (options.showDriver && load.driver) metaParts.push(load.driver.name);
  const range = loadDateRange(load.pickupDate, load.promisedDeliveryDate);
  if (range) metaParts.push(range);
  if (options.nextAction) metaParts.push(options.nextAction);

  const exceptionDetail = loadExceptionWord(load);

  return {
    title,
    meta: metaParts.join(' · '),
    exceptionWord: shortExceptionWord(exceptionDetail),
    exceptionDetail,
    money: formatMoney(options.money),
  };
}

/**
 * A route-rail stop's own state, as the load detail screen already knows it.
 * `undefined` is a legitimate answer — a screen that has not wired this yet
 * gets the quiet default rather than a colour that claims something.
 */
export interface StopDotState {
  /** This stop is DONE: signed / delivered / confirmed by the office. */
  completed?: boolean;
  /** This stop carries a real exception right now (needs-you-now). */
  exception?: boolean;
}

export type StopDotTone = 'muted' | 'success' | 'warning';

/**
 * FIXED (slop wave A5): the rail coloured its dots by stop TYPE — pickup
 * amber, delivery green (`operational-components.tsx`, `dotColor = pickup ?
 * warning : success`). That paints a signed pickup as "needs you now" and an
 * untouched delivery as "terminal good" on every load detail screen
 * (`owner__load-detail__light.png`), which is exactly what spec §4 rations
 * those two hues against. State decides now:
 *
 *   green  = this stop is completed (terminal good)
 *   amber  = this stop carries a real exception (needs you now)
 *   muted  = an ordinary stop, whichever end of the route it is
 *
 * An exception outranks completion: a delivered stop with a live problem is
 * still the thing you have to look at.
 */
export function stopDotTone(state: StopDotState | undefined): StopDotTone {
  if (state?.exception) return 'warning';
  if (state?.completed) return 'success';
  return 'muted';
}
