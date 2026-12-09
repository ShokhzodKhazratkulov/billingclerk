/** Client-safe contract for ephemeral Trip-candidate location search. */
import { z } from "zod";

const sessionTokenSchema = z.string().uuid();

/**
 * A server-signed receipt is deliberately opaque to the browser. It proves
 * that the location facts came from a Haulspan-authenticated provider call.
 * The signed storage claim distinguishes temporary Search Box facts from
 * permanent Geocoding facts; clients may never author coordinates directly.
 */
/**
 * Mapbox ids are opaque provider strings, not short handles. Search Box POI and
 * place ids are compact (`dXJuOm1ieHBvaTo…`), but Search Box and Geocoding v6
 * ADDRESS ids are `urn:mbxadr:<base64url payload>` values that run well past
 * the previous 500-character bound.
 *
 * What was MEASURED: the 2026-08-25 production UAT selected a street-address
 * suggestion and received `400 Too big` from this schema's `max(500)`, which
 * proves the rejected id was at least 501 characters. The literal id was not
 * captured in the report, so its exact length is unknown and is NOT asserted
 * here. What is INFERRED: the `urn:mbxadr:` prefix wraps a base64url-encoded
 * provider payload whose size scales with the encoded address record, so the
 * failing length is a property of the id CLASS (address), not of one result —
 * consistent with the report that only short POI/place ids ever worked.
 * 2048 is therefore chosen as ~4x the proven-exceeded floor. The largest ids
 * exercised in this repository are the 2,048-character receipt fixture and the
 * 900-character route fixture; if a future id is rejected at 2048, record the
 * observed length here before widening again.
 */
export const MAX_TRIP_MAPBOX_ID_LENGTH = 2_048;

/**
 * Character bounds for the location facts that may enter a signed receipt.
 * The receipt payload schema and every provider-response schema share these,
 * so a provider string that a parse accepts can never overflow the mint.
 */
export const TRIP_LOCATION_FACT_MAX = {
  name: 200,
  address: 500,
  city: 200,
  state: 80,
  postalCode: 40,
  locationType: 80,
  actorId: 200,
} as const;

/**
 * Wire bound for the signed receipt. It must stay above the largest token a
 * schema-legal payload can mint, or a legal provider result would throw inside
 * minting (a 500) instead of being refused at parse time.
 *
 * Measured with every field at its character bound (`location-receipt.test.ts`
 * pins the ASCII and 3-byte cases):
 *   ASCII         3,806 payload bytes → 5,119-character token
 *   2-byte (é)    7,354 payload bytes → 9,850-character token
 *   3-byte (文)  10,902 payload bytes → 14,580-character token
 *   4-byte (𝄞)    7,354 payload bytes → 9,850-character token (surrogate pairs
 *                 spend two schema characters each, so they are not the worst
 *                 case — 3-byte BMP characters are)
 * zod bounds count UTF-16 characters, not bytes, so the bound must clear the
 * 3-byte worst case: 16,384.
 */
export const MAX_TRIP_LOCATION_RECEIPT_LENGTH = 16_384;
export const tripLocationReceiptSchema = z
  .string()
  .min(1)
  .max(MAX_TRIP_LOCATION_RECEIPT_LENGTH);

/**
 * Character bounds for a suggest query, shared by the server schema below and
 * the browser's request gate so the two can never disagree. A query outside
 * these bounds is not a request worth spending: under the floor Search Box has
 * nothing to match, and over the ceiling the server refuses the body with a
 * 400 before any provider call.
 */
export const TRIP_LOCATION_SUGGEST_QUERY_BOUNDS = { min: 2, max: 256 } as const;

/**
 * May this query leave the browser as a suggest request?
 *
 * Trims first, exactly as the wire schema does, so the client's decision is
 * made on the same string the server will validate.
 */
export function canSuggestTripLocationQuery(query: string): boolean {
  const trimmed = query.trim();
  return (
    trimmed.length >= TRIP_LOCATION_SUGGEST_QUERY_BOUNDS.min &&
    trimmed.length <= TRIP_LOCATION_SUGGEST_QUERY_BOUNDS.max
  );
}

export const tripLocationSearchSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("suggest"),
    query: z
      .string()
      .trim()
      .min(TRIP_LOCATION_SUGGEST_QUERY_BOUNDS.min)
      .max(TRIP_LOCATION_SUGGEST_QUERY_BOUNDS.max),
    sessionToken: sessionTokenSchema,
  }).strict(),
  z.object({
    action: z.literal("retrieve"),
    mapboxId: z.string().trim().min(1).max(MAX_TRIP_MAPBOX_ID_LENGTH),
    sessionToken: sessionTokenSchema,
  }).strict(),
]);

export type TripLocationSearchInput = z.infer<typeof tripLocationSearchSchema>;

export interface TripLocationSuggestion {
  mapboxId: string;
  name: string;
  description: string;
  featureType: string | null;
}

/**
 * Accessible name for ONE place suggestion row.
 *
 * A screen reader must hear the place, never the provider key. rc-select's
 * virtual mode renders a hidden `role="option"` whose text content is the
 * option VALUE, and this combobox's value is `suggestion.mapboxId` — an opaque
 * base64 Mapbox id. Every rendered option carries this string as its explicit
 * `aria-label` so the name is the place, whatever rc-select renders.
 */
export function tripLocationSuggestionLabel(
  suggestion: Pick<TripLocationSuggestion, "name" | "description">
): string {
  const name = suggestion.name.trim();
  const description = suggestion.description.trim();
  if (!name) return description || "Unnamed place";
  if (!description || description === name) return name;
  return `${name}, ${description}`;
}

export interface TripLocationFacts {
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  locationType: string | null;
  latitude: number;
  longitude: number;
}

/**
 * Why a retrieve did NOT reach permanent storage. This is advisory UI copy
 * only: it is NOT part of the signed receipt, is never sent back to the
 * server, and no server decision may read it. `storage` inside the signed
 * receipt remains the only authority on durability.
 */
export type TripLocationPermanentAdvisory =
  | "ok"
  | "no_address"
  | "address_too_long"
  | "not_confirmed"
  | "provider_unreadable";

export interface TripLocationSelection extends TripLocationFacts {
  /** Search Box facts remain temporary; Geocoding v6 permanent facts may promote. */
  storage: "temporary" | "permanent";
  receipt: string;
  /** Unsigned advisory (see `TripLocationPermanentAdvisory`). Optional because
   * selections rebuilt from stored candidates carry no provider outcome. */
  permanent?: TripLocationPermanentAdvisory;
}

export type TripLocationSearchResponse =
  | {
      action: "suggest";
      suggestions: TripLocationSuggestion[];
      attribution: string;
    }
  | {
      action: "retrieve";
      location: TripLocationSelection;
      attribution: string;
    };
