import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  permanentlyGeocodeTripAddress,
  retrieveTripLocation,
  suggestTripLocations,
} from "./mapbox-search-server";
import { MAX_TRIP_MAPBOX_ID_LENGTH } from "./location-search-contract";

const originalToken = process.env.MAPBOX_TOKEN;

beforeEach(() => {
  process.env.MAPBOX_TOKEN = "sk.test-mapbox";
});

afterEach(() => {
  if (originalToken == null) delete process.env.MAPBOX_TOKEN;
  else process.env.MAPBOX_TOKEN = originalToken;
});

describe("ephemeral Mapbox Trip location search", () => {
  it("sanitizes suggestions and preserves the session token", async () => {
    const fetcher = vi.fn<
      (input: URL | RequestInfo) => Promise<Response>
    >(async () => Response.json({
      attribution: "© 2026 Mapbox and its suppliers.",
      suggestions: [{
        mapbox_id: "mbx-1",
        name: "Manheim Dallas",
        feature_type: "poi",
        full_address: "1215 E Airport Fwy, Irving, Texas 75062",
      }],
    }));
    await expect(suggestTripLocations(
      "Manheim Dallas",
      "6611f6bc-5dd9-4373-a582-b38482be0433",
      fetcher as unknown as typeof fetch
    )).resolves.toEqual({
      action: "suggest",
      attribution: "© 2026 Mapbox and its suppliers.",
      suggestions: [{
        mapboxId: "mbx-1",
        name: "Manheim Dallas",
        description: "1215 E Airport Fwy, Irving, Texas 75062",
        featureType: "poi",
      }],
    });
    const calledUrl = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(calledUrl.searchParams.get("session_token")).toBe(
      "6611f6bc-5dd9-4373-a582-b38482be0433"
    );
    expect(calledUrl.searchParams.get("country")).toBe("US");
  });

  it("returns exact retrieved coordinates and normalized locality", async () => {
    const fetcher = vi.fn<
      (input: URL | RequestInfo) => Promise<Response>
    >(async () => Response.json({
      attribution: "© 2026 Mapbox and its suppliers.",
      features: [{
        geometry: { type: "Point", coordinates: [-96.95, 32.84] },
        properties: {
          name: "Manheim Dallas",
          feature_type: "poi",
          full_address: "1215 E Airport Fwy, Irving, TX 75062",
          context: {
            place: { name: "Irving" },
            region: { name: "Texas", region_code: "US-TX" },
            postcode: { name: "75062" },
          },
        },
      }],
    }));
    await expect(retrieveTripLocation(
      "mbx-1",
      "6611f6bc-5dd9-4373-a582-b38482be0433",
      fetcher as unknown as typeof fetch
    )).resolves.toEqual({
      action: "retrieve",
      attribution: "© 2026 Mapbox and its suppliers.",
      location: {
        name: "Manheim Dallas",
        address: "1215 E Airport Fwy, Irving, TX 75062",
        city: "Irving",
        state: "TX",
        postalCode: "75062",
        locationType: "poi",
        latitude: 32.84,
        longitude: -96.95,
      },
    });
  });

  it("requests permanent Geocoding and derives every durable fact and attribution from that response", async () => {
    const temporary = {
      name: "Search Box POI must not persist",
      address: "1215 E Airport Fwy, Irving, TX 75062",
      city: "Wrong Search City",
      state: "CA",
      postalCode: "99999",
      locationType: "poi",
      latitude: 1,
      longitude: 2,
    };
    const fetcher = vi.fn<
      (input: URL | RequestInfo) => Promise<Response>
    >(async () => Response.json({
      attribution: "Permanent Geocoding attribution",
      features: [{
        properties: {
          mapbox_id: "permanent-address-1",
          feature_type: "address",
          name: "1215 East Airport Freeway",
          full_address: "1215 East Airport Freeway, Irving, Texas 75062, United States",
          coordinates: { longitude: -96.95, latitude: 32.84 },
          context: {
            place: { name: "Irving" },
            region: { name: "Texas", region_code: "US-TX" },
            postcode: { name: "75062" },
          },
        },
      }],
    }));

    await expect(permanentlyGeocodeTripAddress(
      temporary,
      fetcher as unknown as typeof fetch
    )).resolves.toEqual({
      ok: true,
      mapboxId: "permanent-address-1",
      attribution: "Permanent Geocoding attribution",
      location: {
        name: "Irving, TX",
        address: "1215 East Airport Freeway, Irving, Texas 75062, United States",
        city: "Irving",
        state: "TX",
        postalCode: "75062",
        locationType: "address",
        latitude: 32.84,
        longitude: -96.95,
      },
    });
    const calledUrl = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(calledUrl.origin + calledUrl.pathname).toBe(
      "https://api.mapbox.com/search/geocode/v6/forward"
    );
    expect(calledUrl.searchParams.get("q")).toBe(temporary.address);
    expect(calledUrl.searchParams.get("permanent")).toBe("true");
    expect(calledUrl.searchParams.get("autocomplete")).toBe("false");
    expect(calledUrl.searchParams.get("types")).toBe("address");
    expect(calledUrl.searchParams.get("limit")).toBe("1");
  });

  it("accepts a long urn:mbxadr address id instead of degrading it to temporary storage", async () => {
    // Observed Geocoding v6 address ids run past the previous 500-character
    // bound. A rejected parse here becomes `permanent = null` in the route, so
    // an exact street address silently reads as temporary planning data.
    const longId = `urn:mbxadr:${"a".repeat(1_200)}`;
    const fetcher = vi.fn<
      (input: URL | RequestInfo) => Promise<Response>
    >(async () => Response.json({
      attribution: "Permanent Geocoding attribution",
      features: [{
        properties: {
          mapbox_id: longId,
          feature_type: "address",
          name: "1215 East Airport Freeway",
          full_address: "1215 East Airport Freeway, Irving, Texas 75062, United States",
          coordinates: { longitude: -96.95, latitude: 32.84 },
          context: {
            place: { name: "Irving" },
            region: { name: "Texas", region_code: "US-TX" },
          },
        },
      }],
    }));
    await expect(permanentlyGeocodeTripAddress({
      name: "Search POI",
      address: "1215 E Airport Fwy, Irving, TX 75062",
      city: null,
      state: null,
      postalCode: null,
      locationType: "poi",
      latitude: 1,
      longitude: 2,
    }, fetcher as unknown as typeof fetch)).resolves.toMatchObject({
      mapboxId: longId,
    });
  });

  it("classifies a no-match permanent address as planning-only, not as 'no address'", async () => {
    const fetcher = vi.fn(async () => Response.json({
      attribution: "Permanent Geocoding attribution",
      features: [],
    }));
    await expect(permanentlyGeocodeTripAddress({
      name: "Search POI",
      address: "Unresolved address",
      city: null,
      state: null,
      postalCode: null,
      locationType: "poi",
      latitude: 10,
      longitude: 20,
    }, fetcher as unknown as typeof fetch)).resolves.toEqual({
      ok: false,
      reason: "not_confirmed",
    });
  });

  it("separates a missing address from an address too long to store durably", async () => {
    const noAddress = vi.fn(async () => Response.json({}));
    await expect(permanentlyGeocodeTripAddress({
      name: "Waco, Texas",
      address: null,
      city: "Waco",
      state: "TX",
      postalCode: null,
      locationType: "place",
      latitude: 31.5,
      longitude: -97.1,
    }, noAddress as unknown as typeof fetch)).resolves.toEqual({
      ok: false,
      reason: "no_address",
    });
    expect(noAddress).not.toHaveBeenCalled();

    const longAddress = `${"1215 East Airport Freeway, ".repeat(12)}Irving, Texas`;
    expect(longAddress.length).toBeGreaterThan(300);
    const oversized = vi.fn(async () => Response.json({
      attribution: "Permanent Geocoding attribution",
      features: [{
        properties: {
          mapbox_id: "permanent-address-1",
          feature_type: "address",
          name: "1215 East Airport Freeway",
          full_address: longAddress,
          coordinates: { longitude: -96.95, latitude: 32.84 },
        },
      }],
    }));
    await expect(permanentlyGeocodeTripAddress({
      name: "Search POI",
      address: "1215 E Airport Fwy",
      city: null,
      state: null,
      postalCode: null,
      locationType: "poi",
      latitude: 10,
      longitude: 20,
    }, oversized as unknown as typeof fetch)).resolves.toEqual({
      ok: false,
      reason: "address_too_long",
    });
  });

  it("bounds every temporary provider fact to the caps a signed receipt accepts", async () => {
    // An overlong REQUIRED fact is refused as a readable provider error; an
    // overlong optional fact is dropped. Neither may reach the mint, which
    // throws out of bounds and would surface as a 500.
    const longName = vi.fn(async () => Response.json({
      attribution: "© 2026 Mapbox and its suppliers.",
      features: [{
        geometry: { type: "Point", coordinates: [-96.95, 32.84] },
        properties: { name: "N".repeat(201), feature_type: "poi" },
      }],
    }));
    await expect(retrieveTripLocation(
      "mbx-1",
      "6611f6bc-5dd9-4373-a582-b38482be0433",
      longName as unknown as typeof fetch
    )).rejects.toMatchObject({ code: "mapbox_search_invalid_response" });

    const longContext = vi.fn(async () => Response.json({
      attribution: "© 2026 Mapbox and its suppliers.",
      features: [{
        geometry: { type: "Point", coordinates: [-96.95, 32.84] },
        properties: {
          name: "Manheim Dallas",
          feature_type: "poi",
          context: {
            place: { name: "Irving" },
            region: { name: "R".repeat(120) },
            postcode: { name: "P".repeat(41) },
          },
        },
      }],
    }));
    await expect(retrieveTripLocation(
      "mbx-1",
      "6611f6bc-5dd9-4373-a582-b38482be0433",
      longContext as unknown as typeof fetch
    )).resolves.toMatchObject({
      location: { city: "Irving", state: null, postalCode: null },
    });
  });

  it("drops a suggestion whose id could never be retrieved instead of failing the batch", async () => {
    const fetcher = vi.fn(async () => Response.json({
      attribution: "© 2026 Mapbox and its suppliers.",
      suggestions: [
        { mapbox_id: "a".repeat(MAX_TRIP_MAPBOX_ID_LENGTH + 1), name: "Unreachable" },
        { mapbox_id: "mbx-2", name: "N".repeat(250), place_formatted: "P".repeat(520) },
      ],
    }));
    const result = await suggestTripLocations(
      "Dallas",
      "6611f6bc-5dd9-4373-a582-b38482be0433",
      fetcher as unknown as typeof fetch
    );
    expect(result.suggestions).toEqual([{
      mapboxId: "mbx-2",
      name: "N".repeat(200),
      description: "P".repeat(500),
      featureType: null,
    }]);
  });

  it("fails closed on missing coordinates", async () => {
    const fetcher = vi.fn(async () => Response.json({
      attribution: "© 2026 Mapbox and its suppliers.",
      features: [{ geometry: { type: "Point", coordinates: [] }, properties: { name: "Bad" } }],
    }));
    await expect(retrieveTripLocation(
      "mbx-1",
      "6611f6bc-5dd9-4373-a582-b38482be0433",
      fetcher as unknown as typeof fetch
    )).rejects.toMatchObject({ code: "mapbox_search_invalid_response" });
  });

  it("fails closed when provider attribution is missing or unbounded", async () => {
    const missing = vi.fn(async () => Response.json({ suggestions: [] }));
    await expect(suggestTripLocations(
      "Dallas",
      "6611f6bc-5dd9-4373-a582-b38482be0433",
      missing as unknown as typeof fetch
    )).rejects.toMatchObject({ code: "mapbox_search_invalid_response" });

    const oversized = vi.fn(async () => Response.json({
      suggestions: [],
      attribution: "x".repeat(1_001),
    }));
    await expect(suggestTripLocations(
      "Dallas",
      "6611f6bc-5dd9-4373-a582-b38482be0433",
      oversized as unknown as typeof fetch
    )).rejects.toMatchObject({ code: "mapbox_search_invalid_response" });
  });
});
