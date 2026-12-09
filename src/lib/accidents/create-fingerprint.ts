import { computeSourceFingerprint } from "@/lib/inbox/fingerprint";
import type { AccidentCreateInput } from "./validation";

/**
 * Versioned, canonical fingerprint for the complete client create intent.
 * requestId is the identity and is deliberately excluded from the content.
 * Every optional value is made explicit because the shared canonicalizer
 * rejects undefined instead of silently dropping a decision-relevant field.
 */
export function accidentCreateFingerprint(input: AccidentCreateInput): string {
  const subject = (
    key: "driverId" | "truckId" | "trailerId" | "tripId" | "loadId"
  ) => ({
    present: Object.prototype.hasOwnProperty.call(input, key),
    value: input[key] ?? null,
  });
  return computeSourceFingerprint("v1", {
    occurredOn: input.occurredOn,
    occurredTime: input.occurredTime ?? null,
    state: input.state ?? null,
    city: input.city ?? null,
    locationNote: input.locationNote ?? null,
    driverId: subject("driverId"),
    driverNameSnapshot: input.driverNameSnapshot ?? null,
    truckId: subject("truckId"),
    trailerId: subject("trailerId"),
    tripId: subject("tripId"),
    loadId: subject("loadId"),
    fatalities: input.fatalities,
    injuries: input.injuries,
    towAway: input.towAway,
    hazmatRelease: input.hazmatRelease,
    driverCondition: input.driverCondition,
    policeAgency: input.policeAgency ?? null,
    policeReportNumber: input.policeReportNumber ?? null,
    driverReceivedMovingTrafficCitationWithin32Hours:
      input.driverReceivedMovingTrafficCitationWithin32Hours,
    operatedOnPublicRoadInCommerce:
      input.operatedOnPublicRoadInCommerce,
    part382CoveredAndSafetySensitive:
      input.part382CoveredAndSafetySensitive,
    excludedActivityOnly: input.excludedActivityOnly,
    drugTestRequired: input.drugTestRequired ?? null,
    drugTestCompletedOn: input.drugTestCompletedOn ?? null,
    preventability: input.preventability ?? null,
    narrative: input.narrative ?? null,
  });
}
