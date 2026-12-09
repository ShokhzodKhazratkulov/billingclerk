/**
 * Pure presentation contract for the Dispatch/Work header (composition
 * rebuild, spec §1). Zero React/React Native import — `operations-queue-
 * header.tsx` imports `TextInput`/`ScrollView`/`Pressable`, and pulling that
 * transitively into a `.test.ts` breaks rollup's parser on React Native's
 * own Flow syntax ("Expected 'from', got 'typeOf'", confirmed empirically —
 * the same trap `today-next-stop-contract.ts` and `platform-copy.ts` were
 * split out to avoid). This file is the ONE thing in that screen worth
 * asserting without a renderer.
 */

/** The Dispatch/Work header meta line: "{n} loads" for anyone dispatching,
 *  "{n} assigned to you" for the driver reading their own list — the only
 *  count the header shows; the filter chips no longer carry their own. */
export function queueMetaLine(
  profileRole: string,
  visibleCount: number,
  isSearching: boolean
): string {
  const base = `${visibleCount} ${profileRole === 'driver' ? 'assigned to you' : 'loads'}`;
  return isSearching ? `${base} · Searching archive…` : base;
}

/** Filter chips live here too (not just in `operations-queue-header.tsx`) so
 *  `resolveQueueFilterParam` below can validate a route param against the
 *  real set with zero React import. The header re-exports both. */
export const FILTERS = ['Active', 'At risk', 'Delivered', 'All'] as const;
export type LoadFilter = (typeof FILTERS)[number];

/** "0 loads" / "1 load" / "n loads" — the same singular/plural shape
 *  `NEXT_STOP_COPY.waiting` uses. A filter chip used to announce "At risk, 1
 *  loads", which every screen reader read verbatim. */
export function loadsCountLabel(count: number): string {
  return count === 1 ? '1 load' : `${count} loads`;
}

/** A filter chip's accessibility label: the chip's own word plus the honest
 *  count, singular or plural. */
export function queueFilterAccessibilityLabel(
  value: string,
  count: number
): string {
  return `${value}, ${loadsCountLabel(count)}`;
}

/**
 * Validates a `filter` route param (e.g. from "All loads" on Today) against
 * the real filter set, so a stale or malformed deep link never silently
 * selects an invalid tab. `undefined`/unknown values resolve to `null` —
 * the caller keeps its own default rather than this module inventing one.
 */
export function resolveQueueFilterParam(
  value: string | string[] | undefined
): LoadFilter | null {
  const candidate = Array.isArray(value) ? value[0] : value;
  return candidate !== undefined && (FILTERS as readonly string[]).includes(candidate)
    ? (candidate as LoadFilter)
    : null;
}
