/**
 * Pure additive verification checks for VIN, route, and parser provenance.
 * Money/lifecycle precedence stays in checks.ts; this module owns only identity
 * normalization and findings against the already-selected rate confirmation.
 */
import type { DocFact, LoadFacts, VerifyFinding } from "./checks";

/** A full VIN is exactly 17 characters. Partial OCR reads are treated as absent. */
const VIN_LEN = 17;

export function normalizeVin(vin: string | null | undefined): string | null {
  if (typeof vin !== "string") return null;
  const normalized = vin.toUpperCase().replace(/[\s-]/g, "");
  return normalized.length === VIN_LEN ? normalized : null;
}

/** Normalize a "City, State" endpoint without inventing missing geography. */
export function normalizeEndpoint(
  location: string | null | undefined
): { city: string; state: string | null } | null {
  if (typeof location !== "string") return null;
  const trimmed = location.trim();
  if (trimmed.length === 0) return null;
  const parts = trimmed
    .split(",")
    .map((part) => part.trim().replace(/\s+/g, " ").toLowerCase())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return null;
  if (parts.length === 1) return { city: parts[0], state: null };
  const state = parts[parts.length - 1];
  const city = parts.slice(0, -1).join(", ");
  return city.length > 0 ? { city, state } : null;
}

/** Compare the parsed VIN with every active canonical vehicle VIN. */
export function evaluateVinMismatch(
  facts: LoadFacts,
  document: DocFact
): VerifyFinding | null {
  const systemVins = (facts.vins ?? [facts.vin])
    .map((vin) => normalizeVin(vin))
    .filter((vin): vin is string => vin !== null)
    .sort();
  const documentVin = normalizeVin(document.parsedVin);
  if (
    systemVins.length === 0 ||
    documentVin === null ||
    systemVins.includes(documentVin)
  ) {
    return null;
  }
  const systemLabel = systemVins.join(", ");
  const fingerprint =
    `vin-mismatch:${facts.loadId}:${systemVins.join("|")}:${documentVin}:${document.id}`;
  return {
    checkType: "vin-mismatch",
    reasoning:
      `VINs on file (${systemLabel}) do not include the parsed ratecon VIN (${document.parsedVin})` +
      `${document.filename ? ` — ${document.filename}` : ""}. Confirm the correct vehicle.`,
    fingerprint,
    payload: {
      checkType: "vin-mismatch",
      loadId: facts.loadId,
      ...(facts.orderId ? { orderId: facts.orderId } : {}),
      loadNumber: facts.loadNumber,
      brokerName: facts.customerName,
      fingerprint,
      systemVin: facts.vins ? systemLabel : facts.vin ?? undefined,
      docVin: document.parsedVin ?? undefined,
      docFilename: document.filename,
      docId: document.id,
      docDate: new Date(document.createdAt).toISOString(),
    },
  };
}

/**
 * Flag a route only when both endpoints exist on both sides and both cities
 * disagree. Formatting, state-only, and one-endpoint differences under-flag.
 */
export function evaluateRouteMismatch(
  facts: LoadFacts,
  document: DocFact
): VerifyFinding | null {
  const systemOrigin = normalizeEndpoint(facts.origin);
  const documentOrigin = normalizeEndpoint(document.parsedOrigin);
  const systemDestination = normalizeEndpoint(facts.destination);
  const documentDestination = normalizeEndpoint(document.parsedDestination);
  if (
    systemOrigin === null ||
    documentOrigin === null ||
    systemDestination === null ||
    documentDestination === null ||
    systemOrigin.city === documentOrigin.city ||
    systemDestination.city === documentDestination.city
  ) {
    return null;
  }
  const fingerprint =
    `route-mismatch:${facts.loadId}:` +
    `${systemOrigin.city}>${documentOrigin.city}|` +
    `${systemDestination.city}>${documentDestination.city}:${document.id}`;
  return {
    checkType: "route-mismatch",
    reasoning:
      `Route on file (${facts.origin} → ${facts.destination}) disagrees with the parsed ratecon ` +
      `(${document.parsedOrigin} → ${document.parsedDestination})` +
      `${document.filename ? ` — ${document.filename}` : ""}. Confirm the lane.`,
    fingerprint,
    payload: {
      checkType: "route-mismatch",
      loadId: facts.loadId,
      ...(facts.orderId ? { orderId: facts.orderId } : {}),
      loadNumber: facts.loadNumber,
      brokerName: facts.customerName,
      fingerprint,
      systemOrigin: facts.origin ?? undefined,
      docOrigin: document.parsedOrigin ?? undefined,
      systemDestination: facts.destination ?? undefined,
      docDestination: document.parsedDestination ?? undefined,
      docFilename: document.filename,
      docId: document.id,
      docDate: new Date(document.createdAt).toISOString(),
    },
  };
}

/** A parser claim explicitly absent from readable source text needs review. */
export function evaluateParseUnconfirmed(
  facts: LoadFacts,
  document: DocFact
): VerifyFinding | null {
  const unconfirmedFields: string[] = [];
  if (document.verifyGrossConfirmed === false) unconfirmedFields.push("gross");
  if (document.verifyVinConfirmed === false) unconfirmedFields.push("vin");
  if (unconfirmedFields.length === 0) return null;
  const fingerprint =
    `parse-unconfirmed:${facts.loadId}:${unconfirmedFields.join(",")}:${document.id}`;
  return {
    checkType: "parse-unconfirmed",
    reasoning:
      `The parser's ${unconfirmedFields.join(" & ")} could not be found in the document's own text` +
      `${document.filename ? ` — ${document.filename}` : ""}. Re-check the load against the original.`,
    fingerprint,
    payload: {
      checkType: "parse-unconfirmed",
      loadId: facts.loadId,
      ...(facts.orderId ? { orderId: facts.orderId } : {}),
      loadNumber: facts.loadNumber,
      brokerName: facts.customerName,
      fingerprint,
      unconfirmedFields,
      docFilename: document.filename,
      docId: document.id,
      docDate: new Date(document.createdAt).toISOString(),
    },
  };
}
