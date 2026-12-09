import "server-only";

import type { OrgSession } from "@/lib/require-auth";
import type { CreateTripInput } from "./contract";
import type { TripWriteFailure } from "./command-store";
import { verifyTripLocationReceipt } from "./location-receipt";

export type ResolvedTripAnchor = NonNullable<CreateTripInput["startAnchor"]>;

export function resolvePermanentTripAnchor(
  receipt: string | null | undefined,
  actor: Pick<OrgSession, "orgId" | "userId">,
  now: Date
): { ok: true; anchor: ResolvedTripAnchor | undefined } | { ok: false; failure: TripWriteFailure } {
  if (!receipt) return { ok: true, anchor: undefined };
  const verified = verifyTripLocationReceipt(receipt, actor, now);
  if (!verified.ok) {
    return {
      ok: false,
      failure: {
        ok: false,
        code: "trip_anchor_receipt_invalid",
        message: "Select the Trip anchor again before saving this plan.",
      },
    };
  }
  if (verified.storage !== "permanent") {
    return {
      ok: false,
      failure: {
        ok: false,
        code: "trip_anchor_not_permanent",
        message: "This place is available for temporary planning only and cannot be saved as a Trip anchor.",
      },
    };
  }
  return {
    ok: true,
    anchor: {
      type: verified.location.locationType,
      name: verified.location.name,
      address: verified.location.address,
      latitude: verified.location.latitude,
      longitude: verified.location.longitude,
    },
  };
}
