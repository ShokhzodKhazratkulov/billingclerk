import "server-only";

import type { Prisma } from "@prisma/client";
import type { OrgSession } from "@/lib/require-auth";
import { verifyTripLocationReceipt } from "./location-receipt";
import type { TripPlanningCandidateFailure } from "./planning-candidate-contract";

export interface PermanentCandidateLocation {
  provider: "mapbox";
  mapboxId: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  locationType: string | null;
  latitude: number;
  longitude: number;
}

export type CandidateLocationsResult =
  | { ok: true; pickup: PermanentCandidateLocation; delivery: PermanentCandidateLocation }
  | TripPlanningCandidateFailure;

function permanentLocation(
  receipt: string,
  actor: Pick<OrgSession, "orgId" | "userId">,
  now: Date
): PermanentCandidateLocation | TripPlanningCandidateFailure {
  const verified = verifyTripLocationReceipt(receipt, actor, now);
  if (!verified.ok) {
    return {
      ok: false,
      code: "candidate_location_invalid",
      message: "Select this candidate place again before saving it.",
    };
  }
  if (verified.storage !== "permanent") {
    return {
      ok: false,
      code: "candidate_location_not_permanent",
      message: "This place is available for temporary planning only and cannot be saved.",
    };
  }
  return {
    provider: "mapbox",
    mapboxId: verified.mapboxId,
    ...verified.location,
  };
}

export function verifyPermanentCandidateLocations(
  input: { pickupReceipt: string; deliveryReceipt: string },
  actor: Pick<OrgSession, "orgId" | "userId">,
  now: Date
): CandidateLocationsResult {
  const pickup = permanentLocation(input.pickupReceipt, actor, now);
  if ("ok" in pickup && pickup.ok === false) return pickup;
  const delivery = permanentLocation(input.deliveryReceipt, actor, now);
  if ("ok" in delivery && delivery.ok === false) return delivery;
  return {
    ok: true,
    pickup: pickup as PermanentCandidateLocation,
    delivery: delivery as PermanentCandidateLocation,
  };
}

export function candidateLocationWriteData(
  locations: Extract<CandidateLocationsResult, { ok: true }>
): Pick<
  Prisma.TripPlanningCandidateUncheckedCreateInput,
  | "pickupProvider"
  | "pickupMapboxId"
  | "pickupName"
  | "pickupAddress"
  | "pickupCity"
  | "pickupState"
  | "pickupPostalCode"
  | "pickupLocationType"
  | "pickupLatitude"
  | "pickupLongitude"
  | "deliveryProvider"
  | "deliveryMapboxId"
  | "deliveryName"
  | "deliveryAddress"
  | "deliveryCity"
  | "deliveryState"
  | "deliveryPostalCode"
  | "deliveryLocationType"
  | "deliveryLatitude"
  | "deliveryLongitude"
> {
  return {
    pickupProvider: locations.pickup.provider,
    pickupMapboxId: locations.pickup.mapboxId,
    pickupName: locations.pickup.name,
    pickupAddress: locations.pickup.address,
    pickupCity: locations.pickup.city,
    pickupState: locations.pickup.state,
    pickupPostalCode: locations.pickup.postalCode,
    pickupLocationType: locations.pickup.locationType,
    pickupLatitude: locations.pickup.latitude,
    pickupLongitude: locations.pickup.longitude,
    deliveryProvider: locations.delivery.provider,
    deliveryMapboxId: locations.delivery.mapboxId,
    deliveryName: locations.delivery.name,
    deliveryAddress: locations.delivery.address,
    deliveryCity: locations.delivery.city,
    deliveryState: locations.delivery.state,
    deliveryPostalCode: locations.delivery.postalCode,
    deliveryLocationType: locations.delivery.locationType,
    deliveryLatitude: locations.delivery.latitude,
    deliveryLongitude: locations.delivery.longitude,
  };
}
