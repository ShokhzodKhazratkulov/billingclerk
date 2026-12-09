"use client";

/**
 * useSearch — GET /api/search?q= -> grouped, ranked, bounded results.
 *
 * Backs the ⌘K command palette's data groups. Replaces the old approach of
 * fetching the FULL loads + customers + drivers tables into the browser and
 * slicing 8 off the top: that pulled thousands of rows on every palette open and
 * matched client-side. This sends the (debounced) term to the server, which does
 * the ILIKE match in Postgres and returns ≤8 rows per group — so the payload is
 * tiny and constant no matter how big the tables grow.
 *
 * Debounce: the caller passes the RAW input value; this hook waits `delayMs`
 * after the last keystroke before it fetches, so a fast typist fires one request
 * per pause, not one per character. Previous-term results are hidden during
 * debounce/fetch so keyboard selection cannot activate a stale match.
 *
 * Read shapes mirror the route's `select` — lean projections, not the full rows.
 */

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { requestJson } from "./request-json";

export interface SearchLoad {
  id: string;
  loadNumber: string | null;
  customerName: string;
  origin: string | null;
  destination: string | null;
  status: string;
}
export interface SearchCustomer {
  id: string;
  name: string;
  mcNumber: string | null;
}
export interface SearchDriver {
  id: string;
  name: string;
  unitNumber: string | null;
}
export interface SearchResults {
  loads: SearchLoad[];
  customers: SearchCustomer[];
  drivers: SearchDriver[];
}

const EMPTY: SearchResults = { loads: [], customers: [], drivers: [] };

/** Debounce a value: returns `value` only after it has stopped changing for
 *  `delayMs`. A pending timer is cleared on each change so only the final value
 *  in a burst ever lands. */
function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs]);
  return debounced;
}

/**
 * @param term    the raw palette input value (undebounced)
 * @param enabled only fetch while the palette is open (mirrors the old
 *                `enabled: open` gating on useLoads/useCustomers/useDrivers)
 */
export function useSearch(term: string, enabled: boolean) {
  const trimmed = term.trim();
  const q = useDebounced(trimmed, 200);

  const query = useQuery<SearchResults>({
    // Key includes the term so each distinct query caches independently and a
    // re-typed term is instant from cache.
    queryKey: ["search", q],
    queryFn: () =>
      requestJson<SearchResults>(`/api/search?q=${encodeURIComponent(q)}`),
    // Only hit the network for a non-empty term while the palette is open. An
    // empty term short-circuits to EMPTY below without a request.
    enabled: enabled && q.length > 0,
    // Results are cheap and change rarely within a palette session; a short
    // stale window avoids refetching the same term on every reopen.
    staleTime: 30_000,
  });

  // With no term (or palette closed) there's nothing to show — return EMPTY so
  // the caller renders its static groups, never a stale previous result.
  const results = enabled && trimmed.length > 0 && q === trimmed && !query.isError
    ? query.data ?? EMPTY : EMPTY;

  // `pending` = "the results don't yet reflect what the user has typed", true
  // across BOTH gaps before an answer lands: (a) the debounce window, where the
  // raw `trimmed` term has moved ahead of the settled `q` (q !== trimmed), and
  // (b) the network fetch for the settled term. The caller gates its
  // "No results found." line on !pending so the empty-state never flashes while
  // an answer is still on the way (adversarial-review finding: isFetching alone
  // misses the debounce gap — it's false while q is still catching up).
  const pending = trimmed.length > 0 && (q !== trimmed || (query.isFetching && q.length > 0));
  return { results, pending, error: enabled && q === trimmed && query.isError };
}
