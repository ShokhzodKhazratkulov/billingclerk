import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * A `RefreshControl`'s `refreshing` flag is a GESTURE-owned signal. iOS starts
 * the spinner the instant `refreshing` turns true, and it only reliably
 * SPINS DOWN when that transition rides on the user's own pull. Bind it to a
 * query's background flag instead — `isRefetching`, `isFetching`,
 * `isLoading`, `isPending`, `fetchStatus` — and a background refetch (tab
 * focus, mount with stale data, reconnect) starts the spinner with no pull
 * behind it; iOS has nothing to spin it back down until the user scrolls the
 * list by hand. That is what the owner saw on Pay (iOS 2609.08.2,
 * 2026-09-08): "I see a loading sign on top, and it gets stuck … until I
 * swipe up." Never wire `refreshing` to a query flag — always route it
 * through the hook below, which is driven ONLY by the pull.
 */

/**
 * Pure state machine behind the same rule, exported separately so the
 * overlap/rejection/single-call guarantees can be unit tested without
 * touching React or react-native. `usePullToRefresh` below does not call
 * this directly — passing a ref-derived closure into an arbitrary function
 * invoked while rendering is exactly what `react-hooks/refs` forbids — but
 * it implements the identical contract inline, inside a `useCallback` body,
 * which is the sanctioned place to read a ref.
 *
 * - A pull while one is already in flight is ignored — no overlapping calls
 *   to `refetch`, no double `setRefreshing(true)`.
 * - `refetch` is awaited; `setRefreshing(false)` runs in a `finally`, so a
 *   rejected refetch still ends the spinner and never throws out of
 *   `onRefresh` (a thrown rejection here would otherwise surface as an
 *   unhandled promise rejection with the spinner left stuck spinning).
 */
export function createPullToRefresh(
  refetch: () => Promise<unknown>,
  setRefreshing: (value: boolean) => void
): () => Promise<void> {
  let inFlight = false;

  return async function onRefresh(): Promise<void> {
    if (inFlight) return;
    inFlight = true;
    setRefreshing(true);
    try {
      await refetch();
    } catch {
      // A failed refresh still ends the spinner; the query surface (error
      // banner, stale data) reports the failure — this controller only owns
      // the gesture's start/stop.
    } finally {
      setRefreshing(false);
      inFlight = false;
    }
  };
}

/**
 * React binding for the same contract as {@link createPullToRefresh}.
 * `refreshing` starts `false` and is driven only by the returned
 * `onRefresh` — never by a query's `isRefetching`/`isFetching`/
 * `isLoading`/`isPending`/`fetchStatus`.
 *
 * All ref reads/writes happen inside the `useCallback` body (an event
 * handler, invoked only when the gesture fires `onRefresh`) or inside the
 * mount/unmount effect — never at the top level of the hook body, which is
 * "during render" and is what `react-hooks/refs` (this repo's ESLint rule)
 * refuses.
 */
export function usePullToRefresh(refetch: () => Promise<unknown>): {
  refreshing: boolean;
  onRefresh: () => Promise<void>;
} {
  const [refreshing, setRefreshing] = useState(false);
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const onRefresh = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setRefreshing(true);
    try {
      await refetch();
    } catch {
      // A failed refresh still ends the spinner; the query surface reports
      // the failure — this hook only owns the gesture's start/stop.
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  }, [refetch]);

  return { refreshing, onRefresh };
}
