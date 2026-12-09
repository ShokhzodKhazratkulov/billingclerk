import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  checkRateLimit: vi.fn(),
  suggestTripLocations: vi.fn(),
  retrieveTripLocation: vi.fn(),
  permanentlyGeocodeTripAddress: vi.fn(),
  mintTripLocationReceipt: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: mocks.checkRateLimit,
  rateLimitedResponse: () => NextResponse.json({ error: "limited" }, { status: 429 }),
}));
vi.mock("@/lib/trips/mapbox-search-server", () => ({
  suggestTripLocations: mocks.suggestTripLocations,
  retrieveTripLocation: mocks.retrieveTripLocation,
  permanentlyGeocodeTripAddress: mocks.permanentlyGeocodeTripAddress,
  TripLocationSearchError: class TripLocationSearchError extends Error {
    constructor(readonly code: string) {
      super(code);
    }
  },
}));
vi.mock("@/lib/trips/location-receipt", () => ({
  mintTripLocationReceipt: mocks.mintTripLocationReceipt,
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));

import { POST } from "./route";
import { TripLocationSearchError } from "@/lib/trips/mapbox-search-server";
import { MAX_TRIP_MAPBOX_ID_LENGTH } from "@/lib/trips/location-search-contract";

const sessionToken = "6611f6bc-5dd9-4373-a582-b38482be0433";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue({ orgId: "org-a", userId: "user-1" });
  mocks.checkRateLimit.mockResolvedValue({ ok: true });
  mocks.suggestTripLocations.mockResolvedValue({
    action: "suggest",
    suggestions: [],
    attribution: "© 2026 Mapbox and its suppliers.",
  });
  mocks.mintTripLocationReceipt.mockImplementation(
    ({ storage }: { storage: string }) => `${storage}-receipt`
  );
});

describe("POST /api/trips/location-search", () => {
  it("requires planning access, checks both budgets, and forwards cancellation", async () => {
    const request = new NextRequest("https://app.example.test/api/trips/location-search", {
      method: "POST",
      body: JSON.stringify({ action: "suggest", query: "Manheim Dallas", sessionToken }),
    });
    const response = await POST(request);
    expect(response.status).toBe(200);
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(mocks.checkRateLimit.mock.calls).toEqual([
      ["search", "org-a"],
      ["search", "org-a:user-1"],
    ]);
    expect(mocks.suggestTripLocations).toHaveBeenCalledWith(
      "Manheim Dallas",
      sessionToken,
      fetch,
      expect.any(AbortSignal)
    );
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("reserves both paid retrieve units before spending and makes zero provider calls when reservation fails", async () => {
    mocks.checkRateLimit
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, retryAfterSeconds: 5 });
    const response = await POST(new NextRequest(
      "https://app.example.test/api/trips/location-search",
      {
        method: "POST",
        body: JSON.stringify({ action: "retrieve", mapboxId: "search-poi", sessionToken }),
      }
    ));

    expect(response.status).toBe(429);
    expect(mocks.checkRateLimit.mock.calls).toEqual([
      ["search", "org-a"],
      ["search", "org-a:user-1"],
      ["search", "org-a"],
      ["search", "org-a:user-1"],
    ]);
    expect(mocks.retrieveTripLocation).not.toHaveBeenCalled();
    expect(mocks.permanentlyGeocodeTripAddress).not.toHaveBeenCalled();
  });

  it("returns and signs only permanent Geocoding facts and attribution", async () => {
    const temporaryLocation = {
      name: "Search POI",
      address: "1215 E Airport Fwy, Irving, TX 75062",
      city: "Irving",
      state: "TX",
      postalCode: "75062",
      locationType: "poi",
      latitude: 1,
      longitude: 2,
    };
    const permanentLocation = {
      name: "Irving, TX",
      address: "1215 East Airport Freeway, Irving, Texas 75062, United States",
      city: "Irving",
      state: "TX",
      postalCode: "75062",
      locationType: "address",
      latitude: 32.84,
      longitude: -96.95,
    };
    mocks.retrieveTripLocation.mockResolvedValue({
      action: "retrieve",
      location: temporaryLocation,
      attribution: "Search Box attribution",
    });
    mocks.permanentlyGeocodeTripAddress.mockResolvedValue({
      ok: true,
      mapboxId: "permanent-address",
      location: permanentLocation,
      attribution: "Geocoding attribution",
    });

    const response = await POST(new NextRequest(
      "https://app.example.test/api/trips/location-search",
      {
        method: "POST",
        body: JSON.stringify({ action: "retrieve", mapboxId: "search-poi", sessionToken }),
      }
    ));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      action: "retrieve",
      attribution: "Geocoding attribution",
      location: {
        ...permanentLocation,
        storage: "permanent",
        permanent: "ok",
        receipt: "permanent-receipt",
      },
    });
    expect(mocks.mintTripLocationReceipt).toHaveBeenCalledWith({
      orgId: "org-a",
      userId: "user-1",
      mapboxId: "permanent-address",
      storage: "permanent",
      location: permanentLocation,
    });
    expect(mocks.mintTripLocationReceipt).not.toHaveBeenCalledWith(
      expect.objectContaining({ location: temporaryLocation, storage: "permanent" })
    );
  });

  it("degrades permanent-provider failures to a signed temporary planning selection", async () => {
    const temporaryLocation = {
      name: "Search POI",
      address: "1215 E Airport Fwy, Irving, TX 75062",
      city: "Irving",
      state: "TX",
      postalCode: "75062",
      locationType: "poi",
      latitude: 32.8,
      longitude: -96.9,
    };
    const permanentFailure = new TripLocationSearchError("mapbox_search_rejected");
    mocks.retrieveTripLocation.mockResolvedValue({
      action: "retrieve",
      location: temporaryLocation,
      attribution: "Search Box attribution",
    });
    mocks.permanentlyGeocodeTripAddress.mockRejectedValue(permanentFailure);

    const response = await POST(new NextRequest(
      "https://app.example.test/api/trips/location-search",
      {
        method: "POST",
        body: JSON.stringify({ action: "retrieve", mapboxId: "search-poi", sessionToken }),
      }
    ));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      action: "retrieve",
      attribution: "Search Box attribution",
      location: {
        ...temporaryLocation,
        storage: "temporary",
        permanent: "provider_unreadable",
        receipt: "temporary-receipt",
      },
    });
    expect(mocks.captureError).toHaveBeenCalledWith(permanentFailure, {
      scope: "api.trips.location-search.permanent-geocode",
      extra: { code: "mapbox_search_rejected" },
    });
  });

  it("refuses unknown fields before provider spend", async () => {
    const response = await POST(new NextRequest(
      "https://app.example.test/api/trips/location-search",
      {
        method: "POST",
        body: JSON.stringify({
          action: "suggest",
          query: "Dallas",
          sessionToken,
          orgId: "org-b",
        }),
      }
    ));
    expect(response.status).toBe(400);
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.suggestTripLocations).not.toHaveBeenCalled();
  });

  it("retrieves a full-length street-address id instead of rejecting it as too big", async () => {
    // Live UAT: every `urn:mbxadr:` street-address suggestion 400'd on the old
    // 500-character bound, so only short POI/place ids could ever be selected —
    // and those never reach permanent storage.
    const mapboxId = `urn:mbxadr:${"a".repeat(889)}`;
    expect(mapboxId).toHaveLength(900);
    expect(MAX_TRIP_MAPBOX_ID_LENGTH).toBeGreaterThanOrEqual(mapboxId.length);
    const location = {
      name: "Irving, TX",
      address: "1215 East Airport Freeway, Irving, Texas 75062, United States",
      city: "Irving",
      state: "TX",
      postalCode: "75062",
      locationType: "address",
      latitude: 32.84,
      longitude: -96.95,
    };
    mocks.retrieveTripLocation.mockResolvedValue({
      action: "retrieve",
      location,
      attribution: "Search Box attribution",
    });
    mocks.permanentlyGeocodeTripAddress.mockResolvedValue({
      ok: true,
      mapboxId,
      location,
      attribution: "Geocoding attribution",
    });
    const response = await POST(new NextRequest(
      "https://app.example.test/api/trips/location-search",
      {
        method: "POST",
        body: JSON.stringify({ action: "retrieve", mapboxId, sessionToken }),
      }
    ));
    expect(response.status).toBe(200);
    expect(mocks.retrieveTripLocation).toHaveBeenCalledWith(
      mapboxId,
      sessionToken,
      fetch,
      expect.any(AbortSignal)
    );
    expect(await response.json()).toMatchObject({
      location: { storage: "permanent", receipt: "permanent-receipt" },
    });
  });

  it("reports WHY a selection stayed temporary without signing that advisory", async () => {
    const temporaryLocation = {
      name: "Waco, Texas",
      address: null,
      city: "Waco",
      state: "TX",
      postalCode: null,
      locationType: "place",
      latitude: 31.5,
      longitude: -97.1,
    };
    mocks.retrieveTripLocation.mockResolvedValue({
      action: "retrieve",
      location: temporaryLocation,
      attribution: "Search Box attribution",
    });
    const cityResponse = await POST(new NextRequest(
      "https://app.example.test/api/trips/location-search",
      {
        method: "POST",
        body: JSON.stringify({ action: "retrieve", mapboxId: "search-place", sessionToken }),
      }
    ));
    expect(await cityResponse.json()).toMatchObject({
      location: { storage: "temporary", permanent: "no_address" },
    });
    expect(mocks.permanentlyGeocodeTripAddress).not.toHaveBeenCalled();
    // The advisory is UI copy only — it must never enter the signed payload.
    expect(mocks.mintTripLocationReceipt).toHaveBeenCalledWith({
      orgId: "org-a",
      userId: "user-1",
      mapboxId: "search-place",
      storage: "temporary",
      location: temporaryLocation,
    });

    for (const reason of ["not_confirmed", "address_too_long"] as const) {
      mocks.retrieveTripLocation.mockResolvedValue({
        action: "retrieve",
        location: { ...temporaryLocation, address: "1215 E Airport Fwy" },
        attribution: "Search Box attribution",
      });
      mocks.permanentlyGeocodeTripAddress.mockResolvedValue({ ok: false, reason });
      const response = await POST(new NextRequest(
        "https://app.example.test/api/trips/location-search",
        {
          method: "POST",
          body: JSON.stringify({ action: "retrieve", mapboxId: "search-address", sessionToken }),
        }
      ));
      expect(await response.json()).toMatchObject({
        location: { storage: "temporary", permanent: reason },
      });
    }
  });

  it("preserves the role refusal", async () => {
    mocks.requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 })
    );
    const response = await POST(new NextRequest(
      "https://app.example.test/api/trips/location-search",
      {
        method: "POST",
        body: JSON.stringify({ action: "retrieve", mapboxId: "mbx-1", sessionToken }),
      }
    ));
    expect(response.status).toBe(403);
    expect(mocks.retrieveTripLocation).not.toHaveBeenCalled();
  });
});
