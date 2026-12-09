import type { ParsedDocument } from "@/lib/validation";
import { normalizeVinInput } from "@/lib/form-format";
import { normalizeDollarInput } from "@/lib/money";
import { hasVehicleDetail, type VehicleDetailInput } from "@/lib/p6/vehicle-contract";
import { carrierRateValues, hasInvalidCarrierRate, hasMissingManifest, parsedPaymentInstructions, paymentMethodValues } from "./document-review";

const DATE_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const STATE_CODES = new Set([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA", "HI", "IA",
  "ID", "IL", "IN", "KS", "KY", "LA", "MA", "MD", "ME", "MI", "MN", "MO",
  "MS", "MT", "NC", "ND", "NE", "NH", "NJ", "NM", "NV", "NY", "OH", "OK",
  "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VA", "VT", "WA", "WI",
  "WV", "WY", "DC",
]);
const STREETISH_RE =
  /\b(?:st|street|rd|road|ave|avenue|blvd|boulevard|dr|drive|ln|lane|ct|court|way|pkwy|parkway|hwy|highway|route|us-\d+|i-\d+)\b/i;
const STREET_THEN_PLACE_RE =
  /^(.+\b(?:st|street|rd|road|ave|avenue|blvd|boulevard|dr|drive|ln|lane|ct|court|way|pkwy|parkway|hwy|highway|route|us-\d+|i-\d+)\b)\s+(.+)$/i;

type LocationNormalization = {
  place: string | null;
  address: string | null;
  needsReview: boolean;
};

/**
 * Privacy-safe parser quality vocabulary. These codes describe only the SHAPE
 * and semantic completeness of an extraction; they never contain document
 * text, customer names, addresses, rates, VINs, provider ids, or model ids.
 * They can therefore be returned to the UI and copied into operational/audit
 * metadata without creating a second store of rate-confirmation data.
 */
export const PARSE_QUALITY_ISSUE_CODES = [
  "EMPTY_EXTRACTION",
  "MODEL_OUTPUT_INVALID",
  "EXTRACTOR_UNAVAILABLE",
  "MISSING_LOAD_IDENTITY",
  "MISSING_ROUTE",
  "PARTIAL_ROUTE",
  "MISSING_VEHICLE_DETAILS",
  "VEHICLE_COUNT_MISMATCH",
  "INVALID_DATE",
  "INVALID_LOCATION",
  "ROUTE_ROLE_AMBIGUOUS",
  "INVALID_VIN_FORMAT",
  "INVALID_MONEY",
  "CANDIDATE_CONFLICT",
  "UPSTREAM_REVIEW_REQUIRED",
  "CONFLICTING_CARRIER_RATES",
  "MISSING_VEHICLE_MANIFEST",
] as const;

export type ParseQualityIssueCode = (typeof PARSE_QUALITY_ISSUE_CODES)[number];

export interface ParseQualityMetadata {
  version: 1;
  status: "ready" | "needs_review";
  score: number;
  maxScore: number;
  issueCodes: ParseQualityIssueCode[];
  candidateCount: number;
  fallbackAttempted: boolean;
}

const PARSE_QUALITY_MAX_SCORE = 18;
const QUALITY_CODE_SET = new Set<string>(PARSE_QUALITY_ISSUE_CODES);
const CANONICAL_VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/;

type ParsedWithQuality = ParsedDocument & { parseQuality?: ParseQualityMetadata };

function uniqueIssueCodes(codes: readonly ParseQualityIssueCode[]): ParseQualityIssueCode[] {
  return [...new Set(codes)];
}

function textPresent(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/** Read only metadata this server generated; reject arbitrary model extras. */
export function parsedDocumentQuality(input: unknown): ParseQualityMetadata | null {
  if (!input || typeof input !== "object") return null;
  const quality = (input as { parseQuality?: unknown }).parseQuality;
  if (!quality || typeof quality !== "object") return null;
  const value = quality as Partial<ParseQualityMetadata>;
  if (
    value.version !== 1 ||
    (value.status !== "ready" && value.status !== "needs_review") ||
    !Number.isInteger(value.score) ||
    !Number.isInteger(value.maxScore) ||
    !Number.isInteger(value.candidateCount) ||
    typeof value.fallbackAttempted !== "boolean" ||
    !Array.isArray(value.issueCodes) ||
    !value.issueCodes.every((code) => typeof code === "string" && QUALITY_CODE_SET.has(code))
  ) return null;
  return {
    version: 1,
    status: value.status,
    score: Number(value.score),
    maxScore: Number(value.maxScore),
    issueCodes: uniqueIssueCodes(value.issueCodes as ParseQualityIssueCode[]),
    candidateCount: Number(value.candidateCount),
    fallbackAttempted: value.fallbackAttempted,
  };
}

/** A candidate is safe to accept without spending the fallback call only when
 * all three rate-confirmation core groups are present and semantically valid. */
export function isStrongParsedDocument(input: unknown): boolean {
  const quality = parsedDocumentQuality(input);
  // Core route/identity/vehicle semantics can be clean while the candidate is
  // still unusually sparse. Let the fallback try to recover rate/date/address
  // facts, but do not turn their legitimate absence into a review issue.
  return quality?.status === "ready" && quality.score >= 12;
}

/** Stable ranking for candidate selection. A semantically clean candidate wins
 * over every review-required candidate; within the same class, retain the most
 * useful extraction and use issue count only as a tie-breaker. */
export function parsedDocumentQualityRank(input: unknown): number {
  const quality = parsedDocumentQuality(input);
  if (!quality) return Number.NEGATIVE_INFINITY;
  // Completeness dominates: a rich candidate with one explicitly reviewable
  // defect is more useful than a sparse candidate that avoided noticing the
  // optional fact. Clean output gets a modest tie-break, not an absolute class.
  const cleanBonus = quality.status === "ready" ? 50 : 0;
  return quality.score * 100 + cleanBonus - quality.issueCodes.length * 25;
}

/** Add candidate-chain context without trusting or exposing any provider/model
 * identity. Used after the winning candidate has been selected. */
export function withParseQualityContext(
  input: ParsedDocument,
  context: {
    candidateCount: number;
    fallbackAttempted: boolean;
    additionalIssueCodes?: readonly ParseQualityIssueCode[];
  }
): ParsedDocument {
  const current = parsedDocumentQuality(input) ?? {
    version: 1 as const,
    status: "needs_review" as const,
    score: 0,
    maxScore: PARSE_QUALITY_MAX_SCORE,
    issueCodes: ["MODEL_OUTPUT_INVALID" as const],
    candidateCount: 0,
    fallbackAttempted: false,
  };
  const issueCodes = uniqueIssueCodes([
    ...current.issueCodes,
    ...(context.additionalIssueCodes ?? []),
  ]);
  const needsReview = issueCodes.length > 0 || input.needsReview === true;
  return {
    ...input,
    needsReview: needsReview ? true : input.needsReview,
    parseQuality: {
      ...current,
      status: needsReview ? "needs_review" : "ready",
      issueCodes,
      candidateCount: context.candidateCount,
      fallbackAttempted: context.fallbackAttempted,
    },
  } as ParsedDocument;
}

function cleanText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\s+/g, " ").trim();
  return cleaned.length > 0 ? cleaned : null;
}

function validDateDay(value: string): boolean {
  const match = DATE_DAY_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function normalizeDateDay(value: unknown): { value: string | null; needsReview: boolean } {
  const cleaned = cleanText(value);
  if (!cleaned) return { value: null, needsReview: false };
  if (validDateDay(cleaned)) return { value: cleaned, needsReview: false };
  return { value: null, needsReview: true };
}

function stateToken(value: string): string | null {
  const match = /^([A-Za-z]{2})(?:\s+\d{5}(?:-\d{4})?)?$/.exec(value.trim());
  if (!match) return null;
  const state = match[1].toUpperCase();
  return STATE_CODES.has(state) ? state : null;
}

function cityState(city: string, state: string): string | null {
  const cleanedCity = city.replace(/\s+/g, " ").trim().replace(/,\s*$/, "");
  if (!cleanedCity || /\d/.test(cleanedCity)) return null;
  return `${cleanedCity}, ${state}`;
}

function parseCityState(value: string): string | null {
  const cleaned = value.replace(/\s*,\s*(?:usa|us|united states)$/i, "").trim();
  const commaParts = cleaned.split(",").map((part) => part.trim()).filter(Boolean);
  if (commaParts.length === 2) {
    const state = stateToken(commaParts[1]);
    return state ? cityState(commaParts[0], state) : null;
  }
  if (commaParts.length === 1) {
    const match = /^(.+?)\s+([A-Za-z]{2})(?:\s+\d{5}(?:-\d{4})?)?$/.exec(commaParts[0]);
    if (!match) return null;
    const state = stateToken(match[2]);
    return state ? cityState(match[1], state) : null;
  }
  return null;
}

function parseFullAddress(value: string): { place: string; address: string } | null {
  const cleaned = value.replace(/\s+/g, " ").trim();
  const parts = cleaned.split(",").map((part) => part.trim()).filter(Boolean);
  if (parts.length < 3 && !STREETISH_RE.test(cleaned)) return null;
  if (parts.length >= 2) {
    const trailingPlace = parseCityState(parts.at(-1) ?? "");
    if (trailingPlace) return { place: trailingPlace, address: cleaned };
    const state = stateToken(parts.at(-1) ?? "");
    const place = state ? cityState(parts.at(-2) ?? "", state) : null;
    if (place) return { place, address: cleaned };
  }
  const streetThenPlace = STREET_THEN_PLACE_RE.exec(cleaned);
  if (streetThenPlace) {
    const trailingPlace = parseCityState(streetThenPlace[2]);
    if (trailingPlace) return { place: trailingPlace, address: cleaned };
  }
  return null;
}

function normalizeLocation(placeValue: unknown, addressValue: unknown): LocationNormalization {
  const rawPlace = cleanText(placeValue);
  const rawAddress = cleanText(addressValue);
  let place: string | null = null;
  let address: string | null = null;
  let needsReview = false;

  const placeAsCity = rawPlace ? parseCityState(rawPlace) : null;
  const placeAsAddress = rawPlace && !placeAsCity ? parseFullAddress(rawPlace) : null;
  const addressAsCity = rawAddress ? parseCityState(rawAddress) : null;
  const addressAsFull = rawAddress && !addressAsCity ? parseFullAddress(rawAddress) : null;

  // Rank semantic candidates instead of trusting which OCR field carried them.
  // A full address is stronger evidence of its own city/state than a conflicting
  // standalone place token. Production Syngin parses repeatedly combined the
  // broker's "Tampa, FL" header with the real Pennsylvania pickup street; taking
  // the standalone place first created an internally impossible stop. Recover the
  // place from the full address and keep the conflict review-gated.
  const fullAddressPlace = addressAsFull?.place ?? placeAsAddress?.place ?? null;
  const standalonePlace = placeAsCity ?? addressAsCity ?? null;
  const observedPlaces = [placeAsCity, placeAsAddress?.place, addressAsCity, addressAsFull?.place]
    .filter((candidate): candidate is string => candidate != null)
    .map((candidate) => candidate.toLowerCase());
  const placesConflict = new Set(observedPlaces).size > 1;
  place = fullAddressPlace ?? standalonePlace ?? null;
  address = placeAsAddress?.address ?? addressAsFull?.address ?? null;
  if (placesConflict) needsReview = true;

  if (rawPlace) {
    if (!placeAsCity && !placeAsAddress) {
      needsReview = true;
      if (!address) address = rawPlace;
    }
  }

  if (rawAddress) {
    if (!addressAsFull && !addressAsCity) {
      // Many rate-cons split the stop cleanly across two OCR fields:
      //   origin = "Dallas, TX", originAddress = "123 Main St".
      // A street-only line cannot recover its city/state on its own, but it is
      // still valid address evidence once the sibling place has been parsed.
      // Preserve it instead of silently dropping it merely because `place`
      // already exists. If the place is also unknown, require human review.
      if (!address) address = rawAddress;
    }
    if (!addressAsFull && !addressAsCity && !place) {
      needsReview = true;
    }
  }

  return { place, address, needsReview };
}

const ORIGIN_STOP_ROLES = new Set(["pickup_stop", "shipper_stop"]);
const DESTINATION_STOP_ROLES = new Set(["delivery_stop", "receiver_stop"]);
const ROUTE_SOURCE_ROLES = new Set([
  ...ORIGIN_STOP_ROLES,
  ...DESTINATION_STOP_ROLES,
  "broker_header",
  "carrier_header",
  "unknown",
]);

export interface ParsedDocumentNormalizationOptions {
  /** Require model-provided evidence that each populated endpoint came from a
   * physical stop section. The AI boundary enables this; legacy/manual callers
   * keep the syntax-only normalizer contract. */
  enforceRouteRoles?: boolean;
}

function normalizeRouteSourceRole(value: unknown): string | null {
  const normalized = cleanText(value)?.toLowerCase().replace(/[\s-]+/g, "_") ?? null;
  if (!normalized) return null;
  return ROUTE_SOURCE_ROLES.has(normalized) ? normalized : "unknown";
}

function hasLocationFact(place: unknown, address: unknown): boolean {
  return cleanText(place) !== null || cleanText(address) !== null;
}

export function parsedVehicleDetailCount(parsedData: unknown): number {
  if (!parsedData || typeof parsedData !== "object" || !("vehicles" in parsedData)) return 0;
  const vehicles = (parsedData as { vehicles?: unknown }).vehicles;
  if (!Array.isArray(vehicles)) return 0;
  return vehicles.filter((vehicle): vehicle is VehicleDetailInput => {
    return vehicle != null && typeof vehicle === "object" && hasVehicleDetail(vehicle as VehicleDetailInput);
  }).length;
}

/** Strongest server-owned unit count declared by the parsed document. */
export function parsedVehicleExpectedCount(parsedData: unknown): number {
  if (!parsedData || typeof parsedData !== "object") return 0;
  const data = parsedData as {
    declaredVehicleCount?: unknown;
    vehicleCount?: unknown;
    vehicles?: unknown;
  };
  const numeric = [data.declaredVehicleCount, data.vehicleCount]
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0 && value <= 12);
  const listedRows = Array.isArray(data.vehicles) && data.vehicles.length <= 12
    ? data.vehicles.length
    : 0;
  // Even an empty detail row is positive positional evidence that the model saw
  // another unit. Preserve that count and require review rather than collapsing
  // the document back to only the rows whose text was readable.
  return Math.max(parsedVehicleDetailCount(parsedData), listedRows, ...numeric, 0);
}

function normalizeObservedVin(value: unknown): { value: string | null; invalid: boolean } {
  const raw = cleanText(value);
  if (!raw) return { value: null, invalid: false };
  const normalized = normalizeVinInput(raw);
  return {
    value: normalized,
    // A partial/garbled observed VIN remains visible raw evidence, but it must
    // not be treated as a canonical identity without an operator review.
    invalid: !CANONICAL_VIN_RE.test(normalized),
  };
}

function qualityScore(input: ParsedDocument, hasVehicle: boolean, vehicleCountCoherent: boolean): number {
  let score = 0;
  if (textPresent(input.loadNumber)) score += 1;
  if (textPresent(input.customerName)) score += 1;
  if (textPresent(input.origin)) score += 2;
  if (textPresent(input.destination)) score += 2;
  if (textPresent(input.originAddress)) score += 1;
  if (textPresent(input.destinationAddress)) score += 1;
  if (hasVehicle) score += 3;
  if (vehicleCountCoherent) score += 1;
  if (input.grossRate !== null && input.grossRate !== undefined && input.grossRate !== "") score += 2;
  if (textPresent(input.pickupDate)) score += 1;
  if (textPresent(input.deliveryDate)) score += 1;
  if (textPresent(input.paymentTerms)) score += 1;
  if (textPresent(input.brokerEmail)) score += 1;
  return score;
}

export function normalizeParsedDocumentForReview(
  input: ParsedDocument,
  options: ParsedDocumentNormalizationOptions = {}
): ParsedDocument {
  const next: ParsedDocument = { ...input };
  const issueCodes: ParseQualityIssueCode[] = [];
  if (input.needsReview === true) issueCodes.push("UPSTREAM_REVIEW_REQUIRED");
  const payment = parsedPaymentInstructions(input);
  next.paymentMethod = payment.paymentMethod || null;
  next.paymentTerms = payment.paymentTerms || null;
  if (paymentMethodValues(input).length > 1) {
    next.paymentMethodCandidates = paymentMethodValues(input);
    issueCodes.push("CANDIDATE_CONFLICT");
  }
  if (carrierRateValues(input).length > 1) issueCodes.push("CONFLICTING_CARRIER_RATES");
  if (hasMissingManifest(input)) issueCodes.push("MISSING_VEHICLE_MANIFEST");

  next.brokerAddress = cleanText(input.brokerAddress);
  next.originSourceRole = normalizeRouteSourceRole(input.originSourceRole);
  next.destinationSourceRole = normalizeRouteSourceRole(input.destinationSourceRole);

  let originPlace: unknown = input.origin;
  let originAddress: unknown = input.originAddress;
  let destinationPlace: unknown = input.destination;
  let destinationAddress: unknown = input.destinationAddress;
  if (options.enforceRouteRoles) {
    if (
      hasLocationFact(originPlace, originAddress) &&
      !ORIGIN_STOP_ROLES.has(next.originSourceRole ?? "")
    ) {
      // A broker/carrier header can contain a perfectly valid street address.
      // Do not prefill that plausible-but-wrong value as the physical pickup.
      originPlace = null;
      originAddress = null;
      issueCodes.push("ROUTE_ROLE_AMBIGUOUS");
    }
    if (
      hasLocationFact(destinationPlace, destinationAddress) &&
      !DESTINATION_STOP_ROLES.has(next.destinationSourceRole ?? "")
    ) {
      destinationPlace = null;
      destinationAddress = null;
      issueCodes.push("ROUTE_ROLE_AMBIGUOUS");
    }
  }

  let invalidMoney = hasInvalidCarrierRate(input);
  for (const key of ["grossRate", "driverPay"] as const) {
    const normalized = normalizeDollarInput(input[key]);
    if (normalized === null) {
      next[key] = null;
      invalidMoney = true;
    } else if (normalized !== "") {
      next[key] = typeof input[key] === "number" ? input[key] : normalized;
    }
  }
  if (invalidMoney) issueCodes.push("INVALID_MONEY");
  if (carrierRateValues(input).length > 1) next.grossRate = null;

  for (const key of ["pickupDate", "deliveryDate", "promisedDeliveryDate"] as const) {
    const normalized = normalizeDateDay(input[key]);
    next[key] = normalized.value;
    if (normalized.needsReview) issueCodes.push("INVALID_DATE");
  }

  const origin = normalizeLocation(originPlace, originAddress);
  next.origin = origin.place;
  next.originAddress = origin.address;
  if (origin.needsReview) issueCodes.push("INVALID_LOCATION");

  const destination = normalizeLocation(destinationPlace, destinationAddress);
  next.destination = destination.place;
  next.destinationAddress = destination.address;
  if (destination.needsReview) issueCodes.push("INVALID_LOCATION");

  let invalidVin = false;
  if (Array.isArray(input.vehicles)) {
    next.vehicles = input.vehicles.map((vehicle) => {
      const observed = normalizeObservedVin(vehicle.rawVin ?? vehicle.vin);
      invalidVin = invalidVin || observed.invalid;
      if (vehicle.rawVin !== undefined) return { ...vehicle, rawVin: observed.value };
      return { ...vehicle, vin: observed.value };
    });
  }
  const legacyVin = normalizeObservedVin(input.vin);
  invalidVin = invalidVin || (legacyVin.invalid && !Array.isArray(input.vehicles));
  const firstVehicle = Array.isArray(next.vehicles) ? next.vehicles[0] : null;
  // v2's ordered collection is authoritative. Keep the compatibility alias in
  // lockstep so verification and legacy readers cannot inspect a different VIN.
  next.vin = firstVehicle
    ? (firstVehicle.rawVin ?? firstVehicle.vin ?? legacyVin.value)
    : legacyVin.value;
  if (invalidVin) issueCodes.push("INVALID_VIN_FORMAT");

  const detailCount = parsedVehicleDetailCount(next);
  const hasLegacyVehicle = hasVehicleDetail({
    vehicleInfo: next.vehicleInfo,
    rawVin: next.vin,
  });
  const hasVehicle = detailCount > 0 || hasLegacyVehicle;
  const expectedVehicleCount = parsedVehicleExpectedCount(next);
  const actualVehicleCount = Array.isArray(next.vehicles)
    ? detailCount
    : hasLegacyVehicle ? 1 : 0;
  const vehicleCountCoherent =
    expectedVehicleCount > 0 && actualVehicleCount === expectedVehicleCount;

  if (!hasVehicle) issueCodes.push("MISSING_VEHICLE_DETAILS");
  if (expectedVehicleCount > actualVehicleCount) issueCodes.push("VEHICLE_COUNT_MISMATCH");

  const hasIdentity = textPresent(next.loadNumber) || textPresent(next.customerName);
  if (!hasIdentity) issueCodes.push("MISSING_LOAD_IDENTITY");
  const hasOrigin = textPresent(next.origin);
  const hasDestination = textPresent(next.destination);
  if (!hasOrigin && !hasDestination) issueCodes.push("MISSING_ROUTE");
  else if (!hasOrigin || !hasDestination) issueCodes.push("PARTIAL_ROUTE");

  const score = qualityScore(next, hasVehicle, vehicleCountCoherent);
  if (score === 0) issueCodes.unshift("EMPTY_EXTRACTION");
  const uniqueCodes = uniqueIssueCodes(issueCodes);
  const needsReview = uniqueCodes.length > 0;

  next.needsReview = needsReview ? true : undefined;
  (next as ParsedWithQuality).parseQuality = {
    version: 1,
    status: needsReview ? "needs_review" : "ready",
    score,
    maxScore: PARSE_QUALITY_MAX_SCORE,
    issueCodes: uniqueCodes,
    candidateCount: 1,
    fallbackAttempted: false,
  };
  return next;
}
