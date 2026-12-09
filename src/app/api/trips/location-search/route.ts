import { NextRequest, NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import {
  tripLocationSearchSchema,
  type TripLocationPermanentAdvisory,
} from "@/lib/trips/location-search-contract";
import {
  permanentlyGeocodeTripAddress,
  retrieveTripLocation,
  suggestTripLocations,
  TripLocationSearchError,
  type PermanentTripLocation,
} from "@/lib/trips/mapbox-search-server";
import { mintTripLocationReceipt } from "@/lib/trips/location-receipt";

export async function POST(request: NextRequest) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return actor;
  const input = parseOr400(
    tripLocationSearchSchema,
    await request.json().catch(() => null)
  );
  if (input instanceof NextResponse) return input;
  // Retrieve can make two paid provider calls (temporary Search Box retrieve,
  // then permanent Geocoding). Reserve the complete worst-case budget before
  // either call so a limiter cannot strand a paid Search Box result halfway.
  const reservedUnits = input.action === "retrieve" ? 2 : 1;
  for (let unit = 0; unit < reservedUnits; unit += 1) {
    for (const key of [actor.orgId, `${actor.orgId}:${actor.userId}`]) {
      const limited = await checkRateLimit("search", key);
      if (!limited.ok) return rateLimitedResponse(limited);
    }
  }
  try {
    const providerSignal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(12_000),
    ]);
    if (input.action === "suggest") {
      const result = await suggestTripLocations(
          input.query,
          input.sessionToken,
          fetch,
          providerSignal
        );
      return NextResponse.json(result, {
        headers: { "Cache-Control": "private, no-store" },
      });
    }

    const temporary = await retrieveTripLocation(
      input.mapboxId,
      input.sessionToken,
      fetch,
      providerSignal
    );
    // The advisory records WHY a retrieve stayed temporary. It is returned
    // beside the signed receipt for UI copy only: it is never signed, never
    // sent back, and no server decision reads it. `storage` inside the receipt
    // remains the only durability authority.
    let advisory: TripLocationPermanentAdvisory = "no_address";
    let permanent: PermanentTripLocation | null = null;
    if (temporary.location.address) {
      try {
        const outcome = await permanentlyGeocodeTripAddress(
          temporary.location,
          fetch,
          providerSignal
        );
        if (outcome.ok) {
          permanent = outcome;
          advisory = "ok";
        } else {
          advisory = outcome.reason;
        }
      } catch (error) {
        if (!(error instanceof TripLocationSearchError)) throw error;
        // Search Box succeeded, so preserve its short-lived planning value even
        // when permanent Geocoding is rejected, unavailable, or unreadable.
        advisory = "provider_unreadable";
        captureError(error, {
          scope: "api.trips.location-search.permanent-geocode",
          extra: { code: error.code },
        });
      }
    }
    const storage = permanent ? "permanent" as const : "temporary" as const;
    const selected = permanent ?? {
      mapboxId: input.mapboxId,
      location: temporary.location,
      attribution: temporary.attribution,
    };
    const result = {
      action: "retrieve" as const,
      attribution: selected.attribution,
      location: {
        ...selected.location,
        storage,
        permanent: advisory,
        receipt: mintTripLocationReceipt({
          orgId: actor.orgId,
          userId: actor.userId,
          mapboxId: selected.mapboxId,
          storage,
          location: selected.location,
        }),
      },
    };
    return NextResponse.json(result, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof TripLocationSearchError) {
      const status = error.code === "mapbox_not_configured" ||
        error.code === "mapbox_search_rejected" ? 503 : 502;
      return NextResponse.json(
        { error: error.message, code: error.code.toUpperCase() },
        { status }
      );
    }
    captureError(error, { scope: "api.trips.location-search.POST" });
    return NextResponse.json(
      { error: "Place search failed." },
      { status: 500 }
    );
  }
}
