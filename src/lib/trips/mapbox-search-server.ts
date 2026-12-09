import "server-only";

import { z } from "zod";
import {
  MAX_TRIP_MAPBOX_ID_LENGTH,
  TRIP_LOCATION_FACT_MAX,
  type TripLocationSearchResponse,
  type TripLocationFacts,
  type TripLocationSuggestion,
} from "./location-search-contract";

const SEARCH_TIMEOUT_MS = 8_000;

/**
 * Provider strings that can reach a signed receipt are bounded HERE, at the
 * parse edge, to exactly the receipt's own caps. A provider value that a parse
 * accepts can therefore never overflow `mintTripLocationReceipt`, which throws
 * on an out-of-bound payload and would surface as a 500 instead of a readable
 * provider refusal. Context-derived facts are nullable, so an overlong one is
 * dropped (`boundedFact`) rather than failing the whole result.
 */
const contextEntrySchema = z.object({
  name: z.string().trim().min(1).max(TRIP_LOCATION_FACT_MAX.city).optional(),
  region_code: z.string().trim().min(1).max(TRIP_LOCATION_FACT_MAX.city).optional(),
  region_code_full: z.string().trim().min(1).max(TRIP_LOCATION_FACT_MAX.city).optional(),
}).passthrough().optional();

function boundedFact(
  value: string | null | undefined,
  max: number
): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return trimmed.length <= max ? trimmed : null;
}

const contextSchema = z.object({
  place: contextEntrySchema,
  locality: contextEntrySchema,
  region: contextEntrySchema,
  postcode: contextEntrySchema,
}).passthrough().optional();

// Suggestions are a display list plus an id we echo back to retrieve. Nothing
// here can reach a signed receipt, so an oversized entry is DROPPED at the
// mapping edge (below) instead of failing the whole batch for one odd row.
const suggestionSchema = z.object({
  mapbox_id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  feature_type: z.string().optional(),
  full_address: z.string().optional(),
  place_formatted: z.string().optional(),
  context: contextSchema,
}).passthrough();

const suggestResponseSchema = z.object({
  suggestions: z.array(suggestionSchema).max(10),
  attribution: z.string().trim().min(1).max(1_000),
}).passthrough();

const featureSchema = z.object({
  geometry: z.object({
    type: z.literal("Point"),
    coordinates: z.tuple([
      z.number().finite().min(-180).max(180),
      z.number().finite().min(-90).max(90),
    ]),
  }).passthrough(),
  properties: z.object({
    // These facts ARE signed when the permanent geocode does not promote them,
    // so they carry the receipt's own caps.
    name: z.string().trim().min(1).max(TRIP_LOCATION_FACT_MAX.name),
    feature_type: z.string().optional(),
    full_address: z.string().trim().min(1).max(TRIP_LOCATION_FACT_MAX.address).optional(),
    place_formatted: z.string().trim().min(1).max(TRIP_LOCATION_FACT_MAX.address).optional(),
    context: contextSchema,
  }).passthrough(),
}).passthrough();

const retrieveResponseSchema = z.object({
  features: z.array(featureSchema).min(1).max(10),
  attribution: z.string().trim().min(1).max(1_000),
}).passthrough();

const permanentAddressFeatureSchema = z.object({
  properties: z.object({
    // Geocoding v6 address ids are long `urn:mbxadr:…` payloads. A tighter
    // bound here does not fail loudly: the response fails to parse, the route
    // swallows the error, and the selection silently degrades to temporary
    // storage — which the candidate form then refuses to save.
    mapbox_id: z.string().min(1).max(MAX_TRIP_MAPBOX_ID_LENGTH),
    feature_type: z.literal("address"),
    // `name` can become the receipt's own name when no city/state context is
    // returned, so it carries the receipt cap rather than a looser 300.
    name: z.string().trim().min(1).max(TRIP_LOCATION_FACT_MAX.name),
    full_address: z.string().trim().min(1).max(TRIP_LOCATION_FACT_MAX.address).optional(),
    place_formatted: z.string().trim().min(1).max(TRIP_LOCATION_FACT_MAX.address).optional(),
    coordinates: z.object({
      longitude: z.number().finite().min(-180).max(180),
      latitude: z.number().finite().min(-90).max(90),
    }).passthrough(),
    context: contextSchema,
  }).passthrough(),
}).passthrough();

const permanentAddressResponseSchema = z.object({
  features: z.array(permanentAddressFeatureSchema).max(5),
  attribution: z.string().trim().min(1).max(1_000),
}).passthrough();

export interface PermanentTripLocation {
  mapboxId: string;
  location: TripLocationFacts;
  attribution: string;
}

/** Why a permanent geocode did or did not produce a durable fact. */
export type PermanentGeocodeOutcome =
  | ({ ok: true } & PermanentTripLocation)
  | { ok: false; reason: "no_address" | "not_confirmed" | "address_too_long" };

export class TripLocationSearchError extends Error {
  constructor(
    readonly code:
      | "mapbox_not_configured"
      | "mapbox_search_rejected"
      | "mapbox_search_failed"
      | "mapbox_search_invalid_response"
  ) {
    super(
      code === "mapbox_not_configured"
        ? "Mapbox place search is not configured."
        : code === "mapbox_search_rejected"
          ? "Mapbox rejected the place-search token."
          : code === "mapbox_search_invalid_response"
            ? "Mapbox returned an unreadable place result."
            : "Mapbox place search is temporarily unavailable."
    );
    this.name = "TripLocationSearchError";
  }
}

function mapboxToken(): string {
  const token = process.env.MAPBOX_TOKEN?.trim() || process.env.MAPBOX_PUBLIC_TOKEN?.trim();
  if (!token) throw new TripLocationSearchError("mapbox_not_configured");
  return token;
}

function signalWithDeadline(requestSignal?: AbortSignal): AbortSignal {
  return requestSignal
    ? AbortSignal.any([requestSignal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)])
    : AbortSignal.timeout(SEARCH_TIMEOUT_MS);
}

async function mapboxJson(
  url: URL,
  fetcher: typeof fetch,
  requestSignal?: AbortSignal
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(url, {
      headers: { Accept: "application/json" },
      signal: signalWithDeadline(requestSignal),
    });
  } catch {
    throw new TripLocationSearchError("mapbox_search_failed");
  }
  if (response.status === 401 || response.status === 403) {
    throw new TripLocationSearchError("mapbox_search_rejected");
  }
  if (!response.ok) throw new TripLocationSearchError("mapbox_search_failed");
  return response.json().catch(() => {
    throw new TripLocationSearchError("mapbox_search_invalid_response");
  });
}

function descriptionOf(value: z.infer<typeof suggestionSchema>): string {
  return value.full_address?.trim() || value.place_formatted?.trim() || value.name;
}

function stateOf(context: z.infer<typeof contextSchema>): string | null {
  const region = context?.region;
  const code = region?.region_code?.trim() || region?.region_code_full?.trim();
  if (!code) return boundedFact(region?.name, TRIP_LOCATION_FACT_MAX.state);
  const segments = code.split("-");
  return boundedFact(segments.at(-1)?.toUpperCase(), TRIP_LOCATION_FACT_MAX.state);
}

export async function suggestTripLocations(
  query: string,
  sessionToken: string,
  fetcher: typeof fetch = fetch,
  requestSignal?: AbortSignal
): Promise<Extract<TripLocationSearchResponse, { action: "suggest" }>> {
  const url = new URL("https://api.mapbox.com/search/searchbox/v1/suggest");
  url.searchParams.set("q", query);
  url.searchParams.set("session_token", sessionToken);
  url.searchParams.set("access_token", mapboxToken());
  url.searchParams.set("country", "US");
  url.searchParams.set("language", "en");
  url.searchParams.set("limit", "6");
  const parsed = suggestResponseSchema.safeParse(
    await mapboxJson(url, fetcher, requestSignal)
  );
  if (!parsed.success) {
    throw new TripLocationSearchError("mapbox_search_invalid_response");
  }
  const suggestions: TripLocationSuggestion[] = parsed.data.suggestions
    // An id past the retrieve bound could never be selected; showing it would
    // reproduce the 400 the dispatcher already reported.
    .filter((value) => value.mapbox_id.length <= MAX_TRIP_MAPBOX_ID_LENGTH)
    .map((value) => ({
      mapboxId: value.mapbox_id,
      name: value.name.slice(0, TRIP_LOCATION_FACT_MAX.name),
      description: descriptionOf(value).slice(0, TRIP_LOCATION_FACT_MAX.address),
      featureType: boundedFact(value.feature_type, TRIP_LOCATION_FACT_MAX.locationType),
    }));
  return {
    action: "suggest",
    suggestions,
    attribution: parsed.data.attribution,
  };
}

export async function retrieveTripLocation(
  mapboxId: string,
  sessionToken: string,
  fetcher: typeof fetch = fetch,
  requestSignal?: AbortSignal
): Promise<{
  action: "retrieve";
  location: TripLocationFacts;
  attribution: string;
}> {
  const url = new URL(
    `https://api.mapbox.com/search/searchbox/v1/retrieve/${encodeURIComponent(mapboxId)}`
  );
  url.searchParams.set("session_token", sessionToken);
  url.searchParams.set("access_token", mapboxToken());
  url.searchParams.set("language", "en");
  const parsed = retrieveResponseSchema.safeParse(
    await mapboxJson(url, fetcher, requestSignal)
  );
  if (!parsed.success) {
    throw new TripLocationSearchError("mapbox_search_invalid_response");
  }
  const feature = parsed.data.features[0];
  const properties = feature.properties;
  const context = properties.context;
  const location: TripLocationFacts = {
    name: properties.name.trim(),
    address: boundedFact(
      properties.full_address ?? properties.place_formatted,
      TRIP_LOCATION_FACT_MAX.address
    ),
    city: boundedFact(
      context?.place?.name ?? context?.locality?.name,
      TRIP_LOCATION_FACT_MAX.city
    ),
    state: stateOf(context),
    postalCode: boundedFact(context?.postcode?.name, TRIP_LOCATION_FACT_MAX.postalCode),
    locationType: boundedFact(properties.feature_type, TRIP_LOCATION_FACT_MAX.locationType),
    longitude: feature.geometry.coordinates[0],
    latitude: feature.geometry.coordinates[1],
  };
  return {
    action: "retrieve",
    location,
    attribution: parsed.data.attribution,
  };
}

/**
 * Search Box data is temporary-use only. Before Haulspan offers promotion to a
 * durable Load, resolve the selected full address through Geocoding v6 with
 * permanent storage explicitly enabled. Only facts parsed from this response
 * may enter a signed receipt or the database.
 *
 * The outcome is CLASSIFIED rather than collapsed to null: the caller has to
 * tell a dispatcher whether the selection was never an address, was an address
 * the geocoder could not confirm, or was too long to store durably. Those three
 * need different next actions, and the previous null could not distinguish them.
 */
export async function permanentlyGeocodeTripAddress(
  temporary: TripLocationFacts,
  fetcher: typeof fetch = fetch,
  requestSignal?: AbortSignal
): Promise<PermanentGeocodeOutcome> {
  const query = temporary.address?.trim();
  if (!query) return { ok: false, reason: "no_address" };

  const url = new URL("https://api.mapbox.com/search/geocode/v6/forward");
  url.searchParams.set("q", query);
  url.searchParams.set("access_token", mapboxToken());
  url.searchParams.set("permanent", "true");
  url.searchParams.set("autocomplete", "false");
  url.searchParams.set("types", "address");
  url.searchParams.set("country", "US");
  url.searchParams.set("language", "en");
  url.searchParams.set("limit", "1");

  const parsed = permanentAddressResponseSchema.safeParse(
    await mapboxJson(url, fetcher, requestSignal)
  );
  if (!parsed.success) {
    throw new TripLocationSearchError("mapbox_search_invalid_response");
  }
  const feature = parsed.data.features[0];
  if (!feature) return { ok: false, reason: "not_confirmed" };

  const properties = feature.properties;
  const context = properties.context;
  const city = boundedFact(
    context?.place?.name ?? context?.locality?.name,
    TRIP_LOCATION_FACT_MAX.city
  );
  const state = stateOf(context);
  const address = properties.full_address ?? (
    properties.place_formatted
      ? `${properties.name}, ${properties.place_formatted}`
      : properties.name
  );
  // Load form/API bounds are 300 characters. An overlong provider address is
  // still useful for temporary planning, but cannot become a durable fact.
  if (address.length > 300) return { ok: false, reason: "address_too_long" };
  return {
    ok: true,
    mapboxId: properties.mapbox_id,
    attribution: parsed.data.attribution,
    location: {
      name: city && state ? `${city}, ${state}` : city ?? state ?? properties.name,
      address,
      city,
      state,
      postalCode: boundedFact(context?.postcode?.name, TRIP_LOCATION_FACT_MAX.postalCode),
      locationType: "address",
      longitude: properties.coordinates.longitude,
      latitude: properties.coordinates.latitude,
    },
  };
}
