/** Independent document-read disagreement gate. Pure and PII-free. */
import type { ParsedDocument } from "@/lib/validation";
import { parsedVehicleExpectedCount } from "@/lib/ingestion/parsed-document-normalization";

function comparableText(value: unknown): string | null {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, " ").trim().toLowerCase();
  return text || null;
}

function comparableMoney(value: unknown): string | null {
  if (value == null || value === "") return null;
  const numeric = Number(String(value).replace(/[$,]/g, ""));
  return Number.isFinite(numeric) ? String(numeric) : comparableText(value);
}

/** True only for conflicting PRESENT facts. One weak read omitting a fact is
 * not disagreement; two reads asserting different values are. */
export function parsedDocumentCandidatesConflict(
  candidates: readonly ParsedDocument[]
): boolean {
  const factValues = (read: (candidate: ParsedDocument) => string | null) => {
    const present = candidates
      .map(read)
      .filter((value): value is string => value != null);
    return new Set(present).size > 1;
  };
  for (const field of [
    "loadNumber",
    "customerName",
    "brokerEmail",
    "brokerAddress",
    "originSourceRole",
    "origin",
    "originAddress",
    "destinationSourceRole",
    "destination",
    "destinationAddress",
    "pickupDate",
    "deliveryDate",
    "promisedDeliveryDate",
    "paymentMethod",
    "paymentTerms",
    "specialInstructions",
    "carrierName",
    "carrierMC",
    "commodity",
  ] as const) {
    if (factValues((candidate) => comparableText(candidate[field]))) return true;
  }
  if (factValues((candidate) => comparableMoney(candidate.grossRate))) return true;
  if (factValues((candidate) => comparableMoney(candidate.driverPay))) return true;
  if (factValues((candidate) => comparableMoney(candidate.distanceMiles))) return true;

  const counts = candidates
    .map(parsedVehicleExpectedCount)
    .filter((count) => count > 0);
  if (new Set(counts).size > 1) return true;

  const rowCount = Math.max(
    ...candidates.map((candidate) =>
      Array.isArray(candidate.vehicles) && candidate.vehicles.length > 0
        ? candidate.vehicles.length
        : candidate.vehicleInfo || candidate.vin
          ? 1
          : 0
    ),
    0
  );
  for (let index = 0; index < rowCount; index += 1) {
    for (const field of [
      "vehicleInfo",
      "vehicleType",
      "vehicleColor",
      "vehicleWeight",
      "vehicleDimensions",
      "vehicleLotNumber",
    ] as const) {
      if (factValues((candidate) => {
        const row = Array.isArray(candidate.vehicles)
          ? candidate.vehicles[index]
          : undefined;
        return comparableText(
          row?.[field] ??
            (index === 0 && field === "vehicleInfo"
              ? candidate.vehicleInfo
              : null)
        );
      })) {
        return true;
      }
    }
    if (factValues((candidate) => {
      const row = Array.isArray(candidate.vehicles)
        ? candidate.vehicles[index]
        : undefined;
      return comparableText(
        row?.rawVin ?? row?.vin ?? (index === 0 ? candidate.vin : null)
      );
    })) {
      return true;
    }
  }
  return false;
}
