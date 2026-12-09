import { describe, it, expect } from "vitest";
import {
  buildSegments,
  summarizeCoverage,
  coverageLabelFor,
  unresolvedEndpoints,
  type ResolvedSegment,
  type SegmentEndpoint,
} from "./segments";

/**
 * P-2 segment geometry and the refuse-rather-than-guess rule.
 *
 * The assertion that matters is `totalMiles === null` on ANY unresolved
 * segment. `Trip.plannedMiles` feeds the `PerMile` compensation basis, so a
 * partial sum presented as a total underpays a real driver by a real amount —
 * the distance analogue of defect class C-5.
 */
const stop = (id: string, place: string | null): SegmentEndpoint => ({
  id,
  place,
  label: `Stop ${id}`,
});

const seg = (
  from: SegmentEndpoint,
  to: SegmentEndpoint,
  miles: number | null,
  reason?: ResolvedSegment["unresolvedReason"]
): ResolvedSegment => ({
  kind: "inter-stop",
  from,
  to,
  miles,
  ...(reason ? { unresolvedReason: reason } : {}),
});

describe("buildSegments", () => {
  const a = stop("a", "Detroit, MI");
  const b = stop("b", "Toledo, OH");
  const c = stop("c", "Columbus, OH");

  it("N stops produce N-1 inter-stop segments, in order", () => {
    const segments = buildSegments([a, b, c]);
    expect(segments).toHaveLength(2);
    expect(segments.map((s) => [s.from.id, s.to.id])).toEqual([
      ["a", "b"],
      ["b", "c"],
    ]);
    expect(segments.every((s) => s.kind === "inter-stop")).toBe(true);
  });

  it("anchors add the deadhead-out and deadhead-home legs around the stops", () => {
    const yard = stop("yard", "Warren, MI");
    const segments = buildSegments([a, b], { start: yard, end: yard });
    expect(segments.map((s) => s.kind)).toEqual(["anchor-out", "inter-stop", "anchor-home"]);
    expect(segments[0].from.id).toBe("yard");
    expect(segments[2].to.id).toBe("yard");
  });

  it("one anchor is fine — a run may start at the yard and end wherever it ends", () => {
    const segments = buildSegments([a, b], { start: stop("yard", "Warren, MI") });
    expect(segments.map((s) => s.kind)).toEqual(["anchor-out", "inter-stop"]);
  });

  it("a single stop with no anchors has NO segment — a real planning state, not an error", () => {
    expect(buildSegments([a])).toEqual([]);
    expect(buildSegments([])).toEqual([]);
  });

  it("does not reorder — sequence is TripStop.sequence and has one owner", () => {
    const segments = buildSegments([c, a, b]);
    expect(segments.map((s) => [s.from.id, s.to.id])).toEqual([
      ["c", "a"],
      ["a", "b"],
    ]);
  });
});

describe("summarizeCoverage — refuse, do not guess", () => {
  const a = stop("a", "Detroit, MI");
  const b = stop("b", "Toledo, OH");
  const c = stop("c", null);

  it("every segment resolved → totalMiles is the sum", () => {
    const cov = summarizeCoverage([seg(a, b, 60), seg(b, a, 60)]);
    expect(cov.totalMiles).toBe(120);
    expect(cov.knownMiles).toBe(120);
    expect(cov.coverageLabel).toBe("2 of 2 segments have distance");
  });

  it("ONE unresolved segment → totalMiles is NULL, not a short sum", () => {
    const cov = summarizeCoverage([seg(a, b, 60), seg(b, c, null, "missing-place")]);
    // The whole point. A caller writing this to Trip.plannedMiles would
    // underpay a PerMile driver by the length of the missing leg.
    expect(cov.totalMiles).toBeNull();
    // The partial sum is still available, but only under a name that cannot be
    // mistaken for a total.
    expect(cov.knownMiles).toBe(60);
    expect(cov.resolvedCount).toBe(1);
    expect(cov.totalCount).toBe(2);
    expect(cov.coverageLabel).toBe("1 of 2 segments have distance");
  });

  it("no segments resolved → totalMiles null and knownMiles 0, never conflated", () => {
    const cov = summarizeCoverage([seg(a, c, null, "missing-place")]);
    expect(cov.totalMiles).toBeNull();
    expect(cov.knownMiles).toBe(0);
    // 0 known miles and "the total is 0" are different claims. The first is
    // true here; the second would be a lie.
    expect(cov.totalMiles).not.toBe(0);
  });

  it("an empty run reports zero segments rather than a false complete", () => {
    const cov = summarizeCoverage([]);
    // totalCount === resolvedCount === 0 must NOT read as "fully resolved".
    expect(cov.totalMiles).toBeNull();
    expect(cov.coverageLabel).toBe("No segments to measure");
  });
});

describe("coverageLabelFor", () => {
  it.each([
    [0, 0, "No segments to measure"],
    [7, 7, "7 of 7 segments have distance"],
    [6, 7, "6 of 7 segments have distance"],
    [0, 3, "0 of 3 segments have distance"],
  ])("(%i, %i) → %s", (resolved, total, expected) => {
    expect(coverageLabelFor(resolved, total)).toBe(expected);
  });
});

describe("unresolvedEndpoints — name the stop to fix, not just the failure", () => {
  const good = stop("good", "Detroit, MI");
  const blank = stop("blank", null);

  it("blames the endpoint with no place", () => {
    const out = unresolvedEndpoints([seg(good, blank, null, "missing-place")]);
    expect(out.map((e) => e.id)).toEqual(["blank"]);
  });

  it("does NOT blame a usable stop when the provider simply failed", () => {
    // Both endpoints are fine; sending the dispatcher to edit one of them would
    // waste their time and teach them to distrust the warning.
    const out = unresolvedEndpoints([seg(good, stop("also", "Toledo, OH"), null, "provider-failed")]);
    expect(out).toEqual([]);
  });

  it("blames both endpoints of an ungeocodable lane — either may be the bare city", () => {
    const cityOnly = stop("city", "Springfield");
    const out = unresolvedEndpoints([seg(good, cityOnly, null, "not-geocodable")]);
    expect(out.map((e) => e.id).sort()).toEqual(["city", "good"]);
  });

  it("reports each stop once even when it breaks several segments", () => {
    const out = unresolvedEndpoints([
      seg(good, blank, null, "missing-place"),
      seg(blank, good, null, "missing-place"),
    ]);
    expect(out.map((e) => e.id)).toEqual(["blank"]);
  });

  it("returns nothing when everything resolved", () => {
    expect(unresolvedEndpoints([seg(good, stop("b", "Toledo, OH"), 60)])).toEqual([]);
  });
});
