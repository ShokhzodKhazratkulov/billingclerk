/**
 * Pure render derivations for `/decisions`.
 *
 * ZERO SERVER IMPORTS (C-8) — imported by `"use client"` components.
 *
 * NOTHING HERE RE-SORTS. The server's order IS the priority decision
 * (docs/INBOX_CONTRACT.md §4 + `src/lib/inbox/read.ts`), and a client-side
 * re-sort would both contradict it and corrupt cursor traversal: the next page
 * is fetched from the LAST SERVER-ORDERED row, so reordering in the browser
 * makes "after this row" mean a position the server never handed out.
 * `partitionByBand` therefore PARTITIONS, preserving relative order inside each
 * part, and never compares two items.
 */
import type {
  InboxBandSummary,
  InboxExposureSummary,
  InboxListEnvelope,
  InboxListItem,
} from "./list-types";
import { EXPOSURE_BAND_PRICED, EXPOSURE_BAND_UNPRICED } from "./contract";

/** Every fetched cursor page merged into one render model. */
export interface FlatInboxList {
  /** The instant the FIRST page fixed — every total below is bounded by it. */
  asOf: string;
  items: InboxListItem[];
  totalCount: number;
  exposureGroups: InboxExposureSummary[];
  bands: InboxBandSummary[];
}

/**
 * The envelope's TOTALS COME FROM THE FIRST PAGE, not the last, and not summed
 * across pages. They already describe the whole filtered set under one `asOf`;
 * re-deriving them from the accumulated rows would report the page count as if
 * it were the tenant's exposure, which is the exact lie the envelope exists to
 * prevent. Later pages carry the same `asOf`, so the first page's copy is not
 * stale — it is the snapshot the traversal was started under.
 */
export function flattenInboxPages(
  pages: readonly InboxListEnvelope[] | undefined
): FlatInboxList | undefined {
  if (pages === undefined || pages.length === 0) return undefined;
  const first = pages[0];
  return {
    asOf: first.asOf,
    items: pages.flatMap((page) => page.items),
    totalCount: first.totalCount,
    exposureGroups: first.exposureGroups,
    bands: first.bands,
  };
}

export interface InboxPartition {
  priced: InboxListItem[];
  unpriced: InboxListItem[];
}

/** Split the server-ordered page into its two bands WITHOUT reordering either.
 *  The unpriced band is rendered as its own labelled section (§4: "the read path
 *  surfaces the unpriced band with its own count"). */
export function partitionByBand(items: readonly InboxListItem[]): InboxPartition {
  const priced: InboxListItem[] = [];
  const unpriced: InboxListItem[] = [];
  for (const item of items) {
    if (item.exposureBand === EXPOSURE_BAND_PRICED) priced.push(item);
    else unpriced.push(item);
  }
  return { priced, unpriced };
}

/** The envelope's summary for one band, or null when the band has no rows in
 *  the filtered set. Null is "this band is empty", NOT "zero dollars". */
export function bandSummary(
  bands: readonly InboxBandSummary[],
  band: number
): InboxBandSummary | null {
  return bands.find((entry) => entry.band === band) ?? null;
}

export function unpricedCount(bands: readonly InboxBandSummary[]): number {
  return bandSummary(bands, EXPOSURE_BAND_UNPRICED)?.count ?? 0;
}

export function pricedCount(bands: readonly InboxBandSummary[]): number {
  return bandSummary(bands, EXPOSURE_BAND_PRICED)?.count ?? 0;
}

/**
 * The distinct `sourceAgent` values present in the LOADED rows, in first-seen
 * order. Used to build the filter CHIPS.
 *
 * STATED LIMITATION, so nobody mistakes this for a roster: these are the agents
 * visible on the pages fetched so far, not every agent that has ever produced a
 * card. An agent whose cards all sit past the current page will not have a chip
 * until those pages load. A true roster needs its own aggregate; adding one to
 * the envelope is a later change, not a silent guess here.
 */
export function agentsInView(items: readonly InboxListItem[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (seen.has(item.sourceAgent)) continue;
    seen.add(item.sourceAgent);
    out.push(item.sourceAgent);
  }
  return out;
}

/** Compact relative age, e.g. "3h ago". Both arguments are explicit — this
 *  module never reads `Date.now()`, so every card on one paint measures against
 *  the same instant (and `react-hooks/purity` stays satisfied). */
export function inboxRelativeTime(iso: string, now: Date): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "unknown";
  const seconds = Math.max(0, Math.round((now.getTime() - then) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
