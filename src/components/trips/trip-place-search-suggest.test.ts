import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  TRIP_LOCATION_SUGGEST_QUERY_BOUNDS,
  canSuggestTripLocationQuery,
  tripLocationSearchSchema,
} from "@/lib/trips/location-search-contract";
import { isSuggestionCommit } from "./trip-place-search-field";

/**
 * The live defect (HS-13): selecting a place suggestion fired one extra suggest
 * POST that the server refused with `400 Too big: <=256`.
 *
 * rc-select's combobox mode calls `onChange` with the chosen OPTION VALUE
 * before it calls `onSelect` (`onInternalSelect` runs `triggerChange` then
 * `triggerSelect`). This field wires the SAME handler to `onSearch` and
 * `onChange`, so the committed option value — an opaque Mapbox id — became the
 * live search query while the retrieve was still in flight and `value` was
 * still null, i.e. while the suggest query was still enabled. Address ids are
 * `urn:mbxadr:<base64url>` strings well past the 256-character query bound, so
 * the request was a guaranteed 400.
 *
 * The id below is a synthetic member of that class: the production report
 * proved the rejected id exceeded the bound but did not capture its literal
 * length, so nothing here asserts a measured size.
 */
const ADDRESS_MAPBOX_ID = `urn:mbxadr:${"aB3-_9Zx".repeat(75)}`;
const POI_MAPBOX_ID = "dXJuOm1ieHBvaTpBY1U2";

const SUGGESTIONS = [
  { mapboxId: POI_MAPBOX_ID, name: "Manheim Dallas", description: "Dallas, Texas" },
  {
    mapboxId: ADDRESS_MAPBOX_ID,
    name: "5300 E Interstate 20",
    description: "Dallas, Texas 75150, United States",
  },
];

const SESSION_TOKEN = "1b3a2b0e-6a58-4c2e-9c9f-3f5e6a7b8c9d";

/**
 * Replays the field's request decisions for one dispatcher: every string the
 * combobox hands back is filtered by the component's commit test, and every
 * resulting query is gated by the hook's request test. Both authorities are the
 * real exported ones; the wiring that connects them to the component and the
 * hook is pinned by the source assertions at the bottom of this file.
 */
function replaySuggestRequests(
  callbacks: readonly string[],
  suggestions = SUGGESTIONS
): string[] {
  const sent: string[] = [];
  let query = "";
  for (const next of callbacks) {
    if (isSuggestionCommit(next, suggestions)) continue;
    query = next;
    const normalized = query.trim();
    if (!canSuggestTripLocationQuery(normalized)) continue;
    if (sent.at(-1) === normalized) continue; // one cached query key, one request
    sent.push(normalized);
  }
  return sent;
}

describe("Trip place search suggest requests", () => {
  it("sends no further suggest request when a suggestion is selected", () => {
    // rc-select's order on a click: onChange(optionValue), then onSelect(optionValue).
    const sent = replaySuggestRequests(["m", "ma", "manheim dal", ADDRESS_MAPBOX_ID]);

    expect(sent).toEqual(["ma", "manheim dal"]);
    expect(sent).not.toContain(ADDRESS_MAPBOX_ID);
  });

  it("treats a committed option value as a selection, never as typing", () => {
    expect(isSuggestionCommit(ADDRESS_MAPBOX_ID, SUGGESTIONS)).toBe(true);
    expect(isSuggestionCommit(POI_MAPBOX_ID, SUGGESTIONS)).toBe(true);
    // A dispatcher's own text is still an edit, even when it looks provider-ish.
    expect(isSuggestionCommit("manheim dal", SUGGESTIONS)).toBe(false);
    expect(isSuggestionCommit("urn:mbxadr:", SUGGESTIONS)).toBe(false);
    expect(isSuggestionCommit(POI_MAPBOX_ID, [])).toBe(false);
  });

  it("never lets an over-256-character query leave the client", () => {
    expect(canSuggestTripLocationQuery(ADDRESS_MAPBOX_ID)).toBe(false);
    expect(replaySuggestRequests([ADDRESS_MAPBOX_ID], [])).toEqual([]);
    expect(canSuggestTripLocationQuery("x".repeat(257))).toBe(false);
    // Trimming happens before the bound, exactly as the wire schema does it.
    expect(canSuggestTripLocationQuery(` ${"x".repeat(256)} `)).toBe(true);
    expect(canSuggestTripLocationQuery(" a ")).toBe(false);
  });

  it("gates on exactly the bounds the server enforces", () => {
    for (const length of [0, 1, 2, 3, 255, 256, 257, 1_000]) {
      const query = "x".repeat(length);
      const serverAccepts = tripLocationSearchSchema.safeParse({
        action: "suggest",
        query,
        sessionToken: SESSION_TOKEN,
      }).success;

      expect(
        { length, client: canSuggestTripLocationQuery(query) },
        `query of ${length} characters`
      ).toEqual({ length, client: serverAccepts });
    }
    expect(TRIP_LOCATION_SUGGEST_QUERY_BOUNDS).toEqual({ min: 2, max: 256 });
  });

  it("wires both authorities into the field and the query hook", () => {
    const field = stripComments(
      readFileSync(new URL("./trip-place-search-field.tsx", import.meta.url), "utf8")
    );
    const hook = stripComments(
      readFileSync(
        new URL("../../lib/hooks/use-trip-location-search.ts", import.meta.url),
        "utf8"
      )
    );

    // Red before the fix: `edit` accepted every combobox callback, and the hook
    // enabled any query of two characters or more.
    expect(field).toContain("if (isSuggestionCommit(next, suggestionRows)) return;");
    expect(hook).toContain("enabled: enabled && canSuggestTripLocationQuery(normalized)");
    expect(hook).not.toContain("normalized.length >= 2");
  });
});

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}
