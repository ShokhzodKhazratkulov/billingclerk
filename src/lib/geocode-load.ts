/**
 * Load-level geocoding — the MapLibre prerequisite.
 *
 * WHAT THIS IS: turn a load's origin/destination free text into stored
 * Load.originLat/originLng/destLat/destLng, so a map component can plot the
 * lane WITHOUT geocoding client-side against Nominatim on every render (the
 * violation LogisticsMap.tsx had — no User-Agent, no cache, no pacing).
 *
 * WHY REUSE lib/mileage: the two endpoints already have a keyless (no-account,
 * no-key) Nominatim geocoder with a User-Agent, a populated-place-type filter,
 * and an ISO3166 state-match verification (see lib/mileage/index.ts). Building
 * a second Nominatim client here would double the courtesy-limit exposure and
 * could drift from the state-verification contract that makes lib/mileage
 * safe to trust with driver-pay-adjacent numbers. geocode-load.ts imports the
 * SAME `geocodeDetailed` building block and refuses exactly like lib/mileage:
 * a bare city with no state token ("Springfield") stays null rather than
 * guessing which Springfield — a wrong point on a map is a worse UX bug than
 * no point. Transport failures are kept distinct from refusals so a provider
 * hiccup can never overwrite a good stored coordinate.
 *
 * NOT LANE-SHAPED: lib/mileage's LaneDistance cache is keyed on the PAIR
 * (originKey, destinationKey) because a driving-distance lookup only makes
 * sense for a pair. A load's two coordinates are independent — an OCR-partial
 * "Chicago" origin next to a clean "Detroit, MI" destination is common, and
 * should still plot the destination. So this module geocodes each endpoint
 * on its own merits (isGeocodablePlace) rather than requiring both endpoints
 * to qualify together (isGeocodableLane). Load's own four columns ARE the
 * cache here: once written, the write-path callers only re-geocode when the
 * origin/destination text actually changed (see scheduleLoadGeocode call
 * sites in lib/loads/create.ts and app/api/loads/route.ts).
 *
 * FAIL-SOFT CONTRACT: every field defaults to null on any failure — an
 * unresolvable place, a provider error, a network outage, or a refused bare
 * city. This function NEVER throws. A load write must never block or fail on
 * a third-party geocoder being unavailable.
 */
import { geocodeDetailed, isGeocodablePlace } from "@/lib/mileage";

/**
 * Per-endpoint outcome. "refused" is a deterministic content decision (bare
 * city, non-place, wrong state) — persisting null for it is correct and
 * clears a stale pin when the text changed. "failed" is transport (timeout,
 * 429/503, network) — the caller must NOT touch stored coordinates for a
 * failed endpoint, or a Nominatim hiccup erases a previously-good point
 * (adversarial review F1).
 */
export type LoadEndpointOutcome =
  | { status: "resolved"; lat: number; lng: number }
  | { status: "refused" }
  | { status: "failed" };

export interface LoadEndpointOutcomes {
  origin: LoadEndpointOutcome;
  dest: LoadEndpointOutcome;
}

/** Per-call ceiling on one Nominatim round trip inside after() — a hung
 *  socket must not pin the serverless invocation to maxDuration. */
const GEOCODE_TIMEOUT_MS = 8_000;

async function geocodeEndpoint(
  place: string | null | undefined
): Promise<LoadEndpointOutcome> {
  if (!place || !isGeocodablePlace(place)) return { status: "refused" };
  try {
    const outcome = await geocodeDetailed(place, AbortSignal.timeout(GEOCODE_TIMEOUT_MS));
    if (outcome.status === "resolved") {
      return { status: "resolved", lat: outcome.point[1], lng: outcome.point[0] };
    }
    return outcome;
  } catch {
    // Anything thrown at this layer is transport-shaped — never a write-path throw.
    return { status: "failed" };
  }
}

/**
 * Resolve a load's origin/destination coordinates. Callers pass the CITY
 * strings first — `origin || originAddress`, NOT `originAddress || origin`:
 * the geocoder's gate is city-shaped ("Manheim, PA"), and a full street
 * address with a trailing ZIP fails the state-token check while the plain
 * city column resolves (adversarial review F2 — measured on the real
 * fixtures). The address form is only a fallback for rows with no city text.
 *
 * Each endpoint resolves independently: a geocodable origin next to an
 * unresolvable destination still returns the origin's point. Sequential (not
 * parallel) awaits, matching fetchLaneMiles's own shape — Nominatim's
 * courtesy policy is ≤1 req/sec and two concurrent requests from one caller
 * would violate it.
 */
export async function geocodeLoadEndpoints(
  origin: string | null | undefined,
  destination: string | null | undefined
): Promise<LoadEndpointOutcomes> {
  return {
    origin: await geocodeEndpoint(origin),
    dest: await geocodeEndpoint(destination),
  };
}

/** The load fields whose text drives geocoding — see loadOriginDestinationChanged. */
export interface LoadPlaceFields {
  origin: string | null | undefined;
  destination: string | null | undefined;
  originAddress: string | null | undefined;
  destinationAddress: string | null | undefined;
}

/**
 * True when an UPDATE would change what geocodeLoadCoordinates resolves —
 * i.e. any of origin/destination/originAddress/destinationAddress differs
 * between the persisted row and the incoming patch. Pure/no I/O so both the
 * web PUT handler and any future update entry point share one definition of
 * "the address text changed" rather than each re-deriving it. `undefined` in
 * `incoming` means "key absent from this patch" (unchanged); an explicit
 * `null` is a real clear and counts as a change when the stored value wasn't
 * already null/empty.
 */
export function loadOriginDestinationChanged(
  before: LoadPlaceFields,
  incoming: Partial<LoadPlaceFields>
): boolean {
  return (Object.keys(incoming) as (keyof LoadPlaceFields)[]).some((key) => {
    if (!(key in incoming)) return false;
    const nextValue = incoming[key];
    if (nextValue === undefined) return false;
    return (before[key] ?? null) !== (nextValue ?? null);
  });
}
