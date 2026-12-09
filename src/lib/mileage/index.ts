/**
 * Lane mileage — turn two free-text city strings into driving miles.
 *
 * WHY A SERVICE AT ALL: straight-line (great-circle) distance is wrong for
 * billing. Chicago→Detroit is ~237mi as the crow flies but ~282mi driven — a
 * ~20% RPM error on every load. Something has to know the road network.
 *
 * WHAT THIS IS NOT: routing. We never draw a map, never show turn-by-turn, and
 * never store a geometry. `overview=false&steps=false` asks OSRM to omit all of
 * it; we read one scalar (`distance`) and discard the rest.
 *
 * PROVIDER CHOICE — keyless on purpose. Nominatim (geocode) + OSRM (distance)
 * need NO account, NO API key, and NO approval, which is why they beat
 * OpenRouteService/Mapbox here despite having no SLA. Every lookup is cached
 * forever in LaneDistance, so an outage degrades to "no miles yet" on a handful
 * of new loads and the next write retries.
 *
 * ⚠️ MILES ARE MONEY-ADJACENT. distanceMiles feeds per-mile recurring deductions
 * (settlement-assembly.ts) and prints $/mi on driver statements. A WRONG number
 * is therefore worse than NO number: it silently moves driver pay. That is why
 * geocoding refuses to guess (isGeocodableLane + state verification below)
 * rather than accepting Nominatim's best-effort match.
 *
 * ⚠️ OSRM_BASE DEFAULTS TO THE PUBLIC DEMO SERVER, WHOSE STATED POLICY RESTRICTS
 * IT TO "reasonable, non-commercial use-cases". BillingClerk is commercial, so
 * the demo server is NOT a compliant long-term default — it is acceptable only
 * for local/one-off evaluation. Point OSRM_BASE at a self-hosted instance before
 * relying on this in production: `docker run -p 5000:5000 osrm/osrm-backend`
 * with a US extract needs no signup and no key, matching the no-API-key
 * requirement. A block is silent (fail-soft), so nothing alerts you.
 *
 * COURTESY LIMITS (not enforced by a key, so we self-police):
 *  - Nominatim asks for ≤1 req/sec and a real User-Agent identifying the app.
 *    Its policy permits smaller one-time bulk tasks that are single-threaded,
 *    paced, and cached — which the backfill script satisfies.
 * Callers doing bulk work MUST pace themselves with LOOKUP_MIN_INTERVAL_MS.
 *
 * FAIL-SOFT CONTRACT: every entry point returns null rather than throwing. A
 * third-party outage must never block a load from being created — miles are a
 * reporting field (see load-settlement-guard.ts), not a money field.
 */

const NOMINATIM_BASE = process.env.NOMINATIM_BASE_URL ?? "https://nominatim.openstreetmap.org";
// Set OSRM_BASE_URL to a self-hosted instance for commercial use — see the
// header note; the public demo default is evaluation-only.
const OSRM_BASE = process.env.OSRM_BASE_URL ?? "https://router.project-osrm.org";
const METERS_PER_MILE = 1609.344;

/** Nominatim's usage policy caps geocoding at ~1 req/sec. Pace bulk callers. */
export const LOOKUP_MIN_INTERVAL_MS = 1_100;

/** Nominatim requires a User-Agent that identifies the application. */
const USER_AGENT = "BillingClerk/1.0 (lane mileage; +https://github.com/ums222/BillingClerk)";

export interface LaneMilesResult {
  miles: number;
  provider: string;
  originLat: number;
  originLng: number;
  destLat: number;
  destLng: number;
}

/**
 * Normalize a free-text place into a stable cache key.
 *
 * Loads carry strings like "Chicago, IL", "  chicago , il ", "Chicago,IL" —
 * all the same lane. Lowercase, collapse whitespace, strip a trailing country,
 * and normalize the comma so those three share one cache row.
 */
export function normalizePlaceKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\s*,\s*/g, ",")
    .replace(/,?\s*(usa|us|united states)$/i, "")
    .trim();
  if (cleaned.length === 0) return null;
  // Insert the missing comma before a trailing 2-letter state: real load data
  // carries "Jersey City NJ" and "Cranberry TWP PA" alongside the comma'd form,
  // and without this they are different cache keys AND fail isGeocodableLane —
  // 49 distinct city strings (71 occurrences) in live data were unresolvable for
  // this reason alone. Requires a preceding letter/period so a bare two-word
  // city ("new york") is never mangled into "new,yo".
  return cleaned.replace(/(^|[a-z.])\s+([a-z]{2})$/, "$1,$2");
}

/**
 * A place we are willing to geocode: must end in a 2-letter state token
 * ("Chicago, IL"). Bare city names are REFUSED, not guessed.
 *
 * Nominatim's limit=1 returns its highest-importance match with no state
 * verification, so a bare "Springfield" silently resolves to Springfield IL/MA
 * regardless of the load's real city. The resulting miles are plausible (a
 * wrong-state delta is typically 100–400mi, far under the 6,000mi absurdity
 * cap), get stamped milesSource="calculated", and are cached in LaneDistance
 * FOREVER and cross-tenant. Since distanceMiles feeds per-mile recurring
 * deductions (settlement-assembly.ts) and prints $/mi on driver statements,
 * that is a wrong number in driver-pay math — refusing to guess is strictly
 * better than a confident wrong answer. Rate-con OCR almost always yields
 * "City, ST", so the coverage cost is small.
 */
function hasStateToken(normalizedKey: string): boolean {
  return /,\s*[a-z]{2}$/.test(normalizedKey);
}

/** True when BOTH endpoints are specific enough to geocode without guessing. */
export function isGeocodableLane(originKey: string, destinationKey: string): boolean {
  return hasStateToken(originKey) && hasStateToken(destinationKey);
}

/**
 * True when a SINGLE free-text place is specific enough to geocode without
 * guessing (see hasStateToken above). Unlike isGeocodableLane (which needs
 * BOTH lane endpoints), a load's two coordinate points are independent — one
 * endpoint carrying a state token and the other not is a real, common shape
 * (e.g. an OCR-partial address), and geocode-load.ts resolves each endpoint
 * on its own merits rather than refusing the whole load.
 */
export function isGeocodablePlace(place: string | null | undefined): boolean {
  const key = normalizePlaceKey(place);
  return key != null && hasStateToken(key);
}

/**
 * Outcome of one geocode attempt, distinguishing WHY there is no point:
 * "refused" = a deterministic content decision (no hit, non-place type, state
 * mismatch) that will repeat on retry — safe to persist as an authoritative
 * null. "failed" = a transport/provider problem (non-2xx, timeout, network)
 * that says nothing about the place — persisting null on it would ERASE a
 * previously-good coordinate (adversarial review F1 on PR #326).
 */
export type GeocodeOutcome =
  | { status: "resolved"; point: [number, number] }
  | { status: "refused" }
  | { status: "failed" };

/**
 * Nominatim forward-geocode: free text → [lng, lat]. Null when nothing
 * matches. Exported so geocode-load.ts (Load.originLat/Lng/destLat/Lng, the
 * MapLibre prerequisite) reuses this ONE building block — same User-Agent,
 * same state verification, same populated-place-type allowlist — rather than
 * standing up a second Nominatim client. Thin adapter over geocodeDetailed;
 * network errors surface as null here (callers treat outage and refusal the
 * same — "no miles yet").
 */
export async function geocode(
  place: string,
  signal?: AbortSignal
): Promise<[number, number] | null> {
  const outcome = await geocodeDetailed(place, signal);
  return outcome.status === "resolved" ? outcome.point : null;
}

/** The tri-state form of `geocode` — see GeocodeOutcome for the contract. */
export async function geocodeDetailed(
  place: string,
  signal?: AbortSignal
): Promise<GeocodeOutcome> {
  // Query the NORMALIZED form ("new london,ct", not "New London CT") so the
  // state token is always present and the verification below cannot be skipped.
  const query = normalizePlaceKey(place) ?? place;
  const url = new URL(`${NOMINATIM_BASE}/search`);
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "1");
  // Car-haul lanes are domestic; constraining the country stops "Springfield"
  // from resolving to Springfield, New Zealand.
  url.searchParams.set("countrycodes", "us");
  // Needed to VERIFY the match landed in the requested state (below).
  url.searchParams.set("addressdetails", "1");

  let body: {
    lat?: string;
    lon?: string;
    addresstype?: string;
    address?: { "ISO3166-2-lvl4"?: string; state?: string };
  }[];
  try {
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal });
    if (!res.ok) return { status: "failed" };
    body = (await res.json()) as typeof body;
  } catch {
    // Network error, abort/timeout, malformed JSON — transport, not content.
    return { status: "failed" };
  }
  const hit = body?.[0];
  if (!hit?.lat || !hit?.lon) return { status: "refused" };

  // Reject street/building-level matches: a lane endpoint is a PLACE. The live
  // "New London CT" incident resolved to addresstype "road" (a residential
  // court in Las Vegas). Populated-place types only.
  // "census" and "statistical" are US Census-designated places — Hauppauge NY
  // and Edgemere MD are real unincorporated towns that Nominatim types this way,
  // and omitting them rejected legitimate lanes. Kept as an ALLOWLIST rather
  // than a denylist of road/building types: an unknown type should fail closed,
  // since a wrong endpoint writes wrong miles into driver pay.
  const PLACE_TYPES = new Set([
    "city", "town", "village", "hamlet", "municipality", "borough",
    "suburb", "county", "state", "administrative", "locality", "place",
    "census", "statistical", "region", "district", "quarter", "neighbourhood",
  ]);
  if (hit.addresstype && !PLACE_TYPES.has(hit.addresstype)) {
    return { status: "refused" };
  }

  // Confirm the hit is in the state we asked for. Nominatim ranks by importance,
  // so "Springfield, MA" can still return a more famous Springfield if the
  // state token is weakly matched — accepting that would cache wrong miles into
  // driver-pay math. ISO3166-2-lvl4 is "US-MA"; compare its suffix.
  //
  // The state token is read from the NORMALIZED key, never the raw string.
  // Live incident: "New London CT" (no comma) matched no state token here, so
  // verification silently SKIPPED and Nominatim returned "New London Court,
  // Las Vegas, Nevada" — a residential street — producing a 2519mi NJ→NV lane
  // that sailed under the 6,000mi cap. A caller passing raw text must never be
  // able to disable this check by omitting a comma.
  const requestedState = normalizePlaceKey(place)?.match(/,\s*([a-z]{2})$/)?.[1]?.toUpperCase();
  if (requestedState) {
    const iso = hit.address?.["ISO3166-2-lvl4"];
    const returnedState = iso?.split("-")[1]?.toUpperCase();
    // Only reject on a POSITIVE mismatch: a missing/odd address block means
    // "can't verify", and refusing those would drop legitimate lanes.
    if (returnedState && returnedState !== requestedState) {
      return { status: "refused" };
    }
  }

  const lat = Number(hit.lat);
  const lng = Number(hit.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { status: "refused" };
  }
  return { status: "resolved", point: [lng, lat] };
}

/**
 * Driving distance between two coordinate pairs, in miles.
 *
 * overview=false + steps=false + alternatives=false strips the geometry, the
 * turn list, and every alternate route from the response — we want the scalar
 * and nothing else.
 */
async function drivingMiles(
  origin: [number, number],
  destination: [number, number],
  signal?: AbortSignal
): Promise<number | null> {
  const coords = `${origin[0]},${origin[1]};${destination[0]},${destination[1]}`;
  const url = new URL(`${OSRM_BASE}/route/v1/driving/${coords}`);
  url.searchParams.set("overview", "false");
  url.searchParams.set("alternatives", "false");
  url.searchParams.set("steps", "false");

  const res = await fetch(url, { signal });
  if (!res.ok) return null;
  const body = (await res.json()) as {
    code?: string;
    routes?: { distance?: number }[];
  };
  if (body.code !== "Ok") return null;
  const meters = body.routes?.[0]?.distance;
  if (meters == null || !Number.isFinite(meters) || meters <= 0) return null;
  const miles = Math.round(meters / METERS_PER_MILE);
  // Guard the absurd: a bad geocode can put an endpoint on another continent.
  // No domestic car-haul lane is 6,000+ miles, so reject rather than store junk.
  if (miles <= 0 || miles > 6_000) return null;
  return miles;
}

/**
 * Resolve driving miles for one lane. Returns null on any failure (unresolvable
 * place, provider error, absurd result) — callers treat null as "no miles known"
 * and carry on.
 */
export async function fetchLaneMiles(
  origin: string,
  destination: string,
  options: { signal?: AbortSignal } = {}
): Promise<LaneMilesResult | null> {
  try {
    const from = await geocode(origin, options.signal);
    if (!from) return null;
    const to = await geocode(destination, options.signal);
    if (!to) return null;
    const miles = await drivingMiles(from, to, options.signal);
    if (miles == null) return null;
    return {
      miles,
      provider: "osrm+nominatim",
      originLng: from[0],
      originLat: from[1],
      destLng: to[0],
      destLat: to[1],
    };
  } catch {
    // Network error, abort, malformed JSON — all mean "no miles", never a throw.
    return null;
  }
}
