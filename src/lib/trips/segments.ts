/**
 * Trip segment geometry and mileage COVERAGE — the pure tier (plan item P-2).
 *
 * ZERO-SERVER-IMPORT MODULE. No `db`, no `with-org`, no `pg`. Client components
 * render the coverage label, and defect class C-8 says a `"use client"` file
 * that transitively pulls in a server module breaks `npm run build` with
 * "Can't resolve 'dns'" while tsc and vitest both stay green. The IO half lives
 * in `segment-distance.ts`; everything here is pure arithmetic over data the
 * caller already fetched.
 *
 * WHAT A SEGMENT IS
 *
 * A trip is an ordered list of stops. A SEGMENT is the leg between two
 * consecutive stops. A run with N stops has N-1 inter-stop segments, plus up to
 * two ANCHOR segments: start anchor → first stop (the deadhead out) and last
 * stop → end anchor (the deadhead home). Anchors are optional, so a trip may
 * legitimately have neither.
 *
 * THE RULE THIS MODULE EXISTS TO ENFORCE: REFUSE, DO NOT GUESS.
 *
 * Total trip mileage is `null` unless EVERY segment resolved. It is never a
 * partial sum wearing the name of a total, and it is never `?? 0`. This is not
 * pedantry — `plannedMiles` feeds the `PerMile` compensation basis, and a
 * silently-short total underpays a real driver by a real amount. A caller that
 * wants "what we know so far" asks for `knownMiles` BY NAME and gets the
 * coverage counts alongside it, so it cannot mistake one for the other.
 *
 * Defect class C-5 is the money-boundary rule; this is its distance analogue.
 */

/** A stop reduced to what mileage needs: its place string and its order. */
export interface SegmentEndpoint {
  /** Stable id for attributing an unresolved segment back to a stop. */
  id: string;
  /**
   * The place string handed to the geocoder. Null when the stop has no usable
   * address — which is a legitimate state, not an error, and simply makes every
   * segment touching it unresolvable.
   */
  place: string | null;
  /** Human label for the coverage report ("Stop 3 · Detroit, MI"). */
  label: string;
}

/** One leg of a run. */
export interface TripSegment {
  kind: "anchor-out" | "inter-stop" | "anchor-home";
  from: SegmentEndpoint;
  to: SegmentEndpoint;
}

/** A segment once mileage has (or has not) been resolved for it. */
export interface ResolvedSegment extends TripSegment {
  /** Driving miles, or null when the lane could not be resolved. NEVER 0-as-unknown. */
  miles: number | null;
  /** Why it is null. Absent when miles resolved. */
  unresolvedReason?: "missing-place" | "same-place" | "not-geocodable" | "provider-failed";
}

export interface SegmentCoverage {
  segments: ResolvedSegment[];
  /** Segments whose miles resolved. */
  resolvedCount: number;
  /** Total segments in the run. */
  totalCount: number;
  /**
   * Sum of the miles we DO know. This is NOT the trip total — read the name.
   * Safe to display as "at least N mi"; never write it to `Trip.plannedMiles`.
   */
  knownMiles: number;
  /**
   * The trip total. NON-NULL ONLY when every segment resolved. This is the only
   * value that may be persisted as plannedMiles or fed to a PerMile basis.
   */
  totalMiles: number | null;
  /** "6 of 7 segments have distance" — the label the plan requires. */
  coverageLabel: string;
}

/**
 * Build the ordered segment list for a run.
 *
 * Stops must already be in execution order; this module does not sort, because
 * ordering is `TripStop.sequence` and re-deriving it here would create a second
 * source of truth for it.
 *
 * Returns an empty list for a run with fewer than two points — a single stop
 * with no anchors has no leg to measure, which is a real state during planning
 * and not an error.
 */
export function buildSegments(
  orderedStops: SegmentEndpoint[],
  anchors?: { start?: SegmentEndpoint | null; end?: SegmentEndpoint | null }
): TripSegment[] {
  const segments: TripSegment[] = [];
  const start = anchors?.start ?? null;
  const end = anchors?.end ?? null;

  if (start && orderedStops.length > 0) {
    segments.push({ kind: "anchor-out", from: start, to: orderedStops[0] });
  }
  for (let i = 0; i < orderedStops.length - 1; i++) {
    segments.push({ kind: "inter-stop", from: orderedStops[i], to: orderedStops[i + 1] });
  }
  if (end && orderedStops.length > 0) {
    segments.push({
      kind: "anchor-home",
      from: orderedStops[orderedStops.length - 1],
      to: end,
    });
  }
  return segments;
}

/**
 * Fold resolved segments into a coverage report.
 *
 * `totalMiles` is null unless every segment resolved. There is deliberately no
 * option to override that: a caller who wants the partial sum reads
 * `knownMiles`, whose name cannot be mistaken for a total.
 */
export function summarizeCoverage(segments: ResolvedSegment[]): SegmentCoverage {
  const totalCount = segments.length;
  const resolved = segments.filter((s) => s.miles != null);
  const resolvedCount = resolved.length;
  const knownMiles = resolved.reduce((sum, s) => sum + (s.miles as number), 0);
  const complete = totalCount > 0 && resolvedCount === totalCount;

  return {
    segments,
    resolvedCount,
    totalCount,
    knownMiles,
    totalMiles: complete ? knownMiles : null,
    coverageLabel: coverageLabelFor(resolvedCount, totalCount),
  };
}

/**
 * "6 of 7 segments have distance".
 *
 * A zero-segment run says so explicitly rather than rendering "0 of 0", which
 * reads as a failure when it actually means "nothing to measure yet".
 */
export function coverageLabelFor(resolvedCount: number, totalCount: number): string {
  if (totalCount === 0) return "No segments to measure";
  if (resolvedCount === totalCount) {
    return `${totalCount} of ${totalCount} segments have distance`;
  }
  return `${resolvedCount} of ${totalCount} segments have distance`;
}

/**
 * The stops whose missing or unusable addresses are blocking a complete total.
 *
 * This is what the UI shows instead of a silently-short number: the dispatcher
 * is told WHICH stop to fix, not merely that mileage is incomplete.
 */
export function unresolvedEndpoints(segments: ResolvedSegment[]): SegmentEndpoint[] {
  const seen = new Set<string>();
  const out: SegmentEndpoint[] = [];
  for (const s of segments) {
    if (s.miles != null) continue;
    for (const endpoint of [s.from, s.to]) {
      // Only blame an endpoint that is actually unusable. On a
      // provider-failed or not-geocodable segment both endpoints may be fine,
      // and naming a good stop sends the dispatcher to edit the wrong row.
      if (endpoint.place != null && s.unresolvedReason !== "not-geocodable") continue;
      if (seen.has(endpoint.id)) continue;
      seen.add(endpoint.id);
      out.push(endpoint);
    }
  }
  return out;
}
