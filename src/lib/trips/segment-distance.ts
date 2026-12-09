import { resolveLaneMiles } from "@/lib/mileage/resolve";
import { isGeocodableLane, normalizePlaceKey } from "@/lib/mileage";
import {
  buildSegments,
  summarizeCoverage,
  type ResolvedSegment,
  type SegmentCoverage,
  type SegmentEndpoint,
  type TripSegment,
} from "./segments";

/**
 * Segment-distance service — the IO tier of plan item P-2.
 *
 * SERVER ONLY. It reaches `resolveLaneMiles`, which touches `db`. The pure
 * arithmetic and the coverage label live in `segments.ts`, which is
 * zero-server-import so client components can render the result (C-8).
 *
 * WHY THIS IS A SERVICE AND NOT A LOOP AT THE CALL SITE
 *
 * Three separate consumers need per-leg mileage — the Phase-4 builder's
 * deadhead figure, `PerMile` compensation, and Phase-12 utilization. If each
 * writes its own loop, each gets its own opinion about what an unresolved
 * segment means, and at least one of them will reach for `?? 0`. That silently
 * underpays a driver on a PerMile basis. One service, one refusal rule.
 *
 * SUBSTRATE THIS DELIBERATELY REUSES RATHER THAN REBUILDS
 *
 * `resolveLaneMiles` already implements exactly the contract a segment needs:
 * read the shared `LaneDistance` cache first, call the provider only on a miss,
 * persist the result, and return NULL rather than a guess for an unusable place,
 * an identical origin/destination, an ungeocodable lane, or a provider failure.
 * Production has 787 cached lanes and 1,227 of 1,526 loads already carry
 * distanceMiles, so most segments answer from cache with no provider call.
 *
 * `LaneDistance` is NOT org-scoped — geography is shared and the table carries
 * no orgId and no RLS policy. That is why this module never opens a `withOrg`
 * transaction: the caller resolves its own tenant-scoped rows first and hands
 * the plain place strings in.
 *
 * SEQUENTIAL, NOT PARALLEL. `LOOKUP_MIN_INTERVAL_MS` in the mileage module
 * throttles the provider to roughly one call per 1.1s. Firing a run's segments
 * through `Promise.all` would stack every cache miss against that limiter at
 * once. Cache hits are cheap and the common case, so the sequential loop costs
 * almost nothing on a warm lane set.
 */

/** Classify why a lane cannot resolve, WITHOUT spending a provider call. */
function staticRefusal(
  from: SegmentEndpoint,
  to: SegmentEndpoint
): ResolvedSegment["unresolvedReason"] | null {
  const originKey = normalizePlaceKey(from.place);
  const destinationKey = normalizePlaceKey(to.place);
  if (!originKey || !destinationKey) return "missing-place";
  // Two consecutive stops at the same normalized place have no lane to price.
  // Legitimate on a real run — several vehicles collected at one auction lot
  // become several stops at one address — so this is a refusal, not an error.
  if (originKey === destinationKey) return "same-place";
  // A bare city is refused rather than guessed: a wrong-state match yields
  // plausible miles that get CACHED FOREVER and then feed per-mile driver pay.
  if (!isGeocodableLane(originKey, destinationKey)) return "not-geocodable";
  return null;
}

/**
 * Resolve mileage for every segment of an ordered run.
 *
 * Never throws for an unresolvable lane — an unknown segment is data, not a
 * fault. It DOES propagate a genuine infrastructure error, because silently
 * reporting "no miles known" when the database is down would let a dispatcher
 * release a run believing mileage was merely uncached.
 */
export async function resolveTripSegments(
  orderedStops: SegmentEndpoint[],
  anchors?: { start?: SegmentEndpoint | null; end?: SegmentEndpoint | null }
): Promise<SegmentCoverage> {
  const segments: TripSegment[] = buildSegments(orderedStops, anchors);
  const resolved: ResolvedSegment[] = [];

  for (const segment of segments) {
    const refusal = staticRefusal(segment.from, segment.to);
    if (refusal) {
      resolved.push({ ...segment, miles: null, unresolvedReason: refusal });
      continue;
    }
    const miles = await resolveLaneMiles(segment.from.place, segment.to.place);
    resolved.push(
      miles == null
        ? { ...segment, miles: null, unresolvedReason: "provider-failed" }
        : { ...segment, miles }
    );
  }

  return summarizeCoverage(resolved);
}

/**
 * The deadhead figure: miles driven with nothing aboard.
 *
 * At v1 that is the two anchor legs — out to the first stop and home from the
 * last. Empty miles BETWEEN stops require knowing what was on the deck at each
 * leg, which is the capacity timeline, which is blocked on P-1
 * (`Trailer.nominalVehicleCapacity` exists nowhere in production).
 *
 * Returns null unless BOTH present anchor legs resolved. A deadhead that
 * silently omits the leg it could not measure is worse than no deadhead: it
 * reads as a good number and understates cost.
 */
export function deadheadMiles(coverage: SegmentCoverage): number | null {
  const anchorLegs = coverage.segments.filter(
    (s) => s.kind === "anchor-out" || s.kind === "anchor-home"
  );
  if (anchorLegs.length === 0) return null;
  if (anchorLegs.some((s) => s.miles == null)) return null;
  return anchorLegs.reduce((sum, s) => sum + (s.miles as number), 0);
}
