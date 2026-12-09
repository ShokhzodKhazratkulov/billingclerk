/**
 * Shared document-parse pipeline: turn a dispatch sheet / rate-con / BOL image
 * or PDF into structured load data via Gemini 3 Flash through OpenRouter. This is the
 * single source of truth used by BOTH the web upload route (/api/upload) and the
 * Telegram bot — keep the prompt + model strategy here so they never drift.
 *
 * MODEL STRATEGY: one pinned model performs two independent reads through one
 * provider boundary. The strongest normalized candidate wins, complementary
 * facts are merged only when non-conflicting, and disagreement forces review.
 * Provider/schema failures fail soft to an explicit needs-review result so the
 * user can enter the load manually; they never masquerade as a successful parse.
 */
import {
  OPENROUTER_MAX_ALBUM_BYTES,
  OPENROUTER_MAX_DOCUMENT_BYTES,
  OPENROUTER_DOCUMENT_MODEL,
  openRouterStructuredJson,
  type OpenRouterFailureReason,
  type OpenRouterProvenance,
} from "@/lib/ai/openrouter";
import {
  normalizeParsedDocumentForReview,
  parsedVehicleExpectedCount,
  parsedDocumentQuality,
  parsedDocumentQualityRank,
  withParseQualityContext,
  type ParseQualityIssueCode,
} from "@/lib/ingestion/parsed-document-normalization";
import { parsedDocumentCandidatesConflict } from "@/lib/ai/parse-document-conflict";
import { captureError } from "@/lib/observe";
import { parsedDocumentSchema, parseLoose, type ParsedDocument } from "@/lib/validation";
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { applyDocumentSourceEvidence } from "@/lib/ingestion/document-review";
import { readPdfText } from "@/lib/verification/read-pdf-text";
export const PARSE_PROMPT = `
  You are a specialized Logistics AI for ${HAULSPAN_IDENTITY.webProductName} Dispatch.
  Analyze the attached dispatch sheet and extract ALL relevant information into a precise JSON format.

  REQUIRED fields for JSON output:
  {
    "schemaVersion": 2,
    "loadNumber": "The unique ID or Load Number",
    "customerName": "The contracting broker/customer/shipper company that tendered the load and pays the carrier; do not substitute a pickup auction/dealership or receiver",
    "brokerEmail": "The contracting broker/customer/shipper's email address printed on the document. If multiple emails appear, PREFER an accounting/billing/AP/remit-to email over a dispatcher's personal contact email. Use null if no email is present — do NOT invent one.",
    "brokerAddress": "Full address of the contracting broker/customer/shipper header, if printed; this is NOT automatically the pickup",
    "originSourceRole": "pickup_stop | shipper_stop | broker_header | carrier_header | unknown",
    "origin": "Pickup city and 2-letter state only, formatted City, ST",
    "originAddress": "Full pickup street address, including city/state/ZIP when printed",
    "destinationSourceRole": "delivery_stop | receiver_stop | broker_header | carrier_header | unknown",
    "destination": "Delivery city and 2-letter state only, formatted City, ST",
    "destinationAddress": "Full delivery street address, including city/state/ZIP when printed",
    "vehicleInfo": "Year Make Model",
    "vin": "Full 17-character alphanumeric VIN if available",
    "vehicleCount": 1,
    "declaredVehicleCount": 1,
    "vehicles": [
      {
        "vehicleInfo": "Year Make Model",
        "vin": "VIN exactly as printed",
        "vehicleType": null,
        "vehicleColor": null,
        "vehicleWeight": null,
        "vehicleDimensions": null,
        "vehicleLotNumber": null
      }
    ],
    "grossRate": number (total amount paid by broker),
    "carrierRateCandidates": [{ "amount": number, "page": 1, "evidence": "Printed label and amount, maximum 240 characters" }],
    "missingVehicleManifest": false,
    "paymentMethod": "BILL | COP | COD when explicitly printed; otherwise null",
    "driverPay": number (only an amount explicitly labeled as driver/carrier pay on the document; otherwise null),
    "paymentTerms": "Payment terms like Net 30, QuickPay, etc",
    "pickupDate": "YYYY-MM-DD (scheduled/actual pickup date)",
    "deliveryDate": "YYYY-MM-DD (scheduled/actual delivery date)",
    "promisedDeliveryDate": "YYYY-MM-DD (the COMMITTED deliver-by date if stated: deliver-by/must-deliver/delivery commitment. Use null if not stated; do NOT copy deliveryDate here)",
    "distanceMiles": 0,
    "specialInstructions": "Any notes, gate codes, or contact names",
    "carrierName": "Carrier identity if listed",
    "carrierMC": "Carrier MC number if listed",
    "commodity": "What is being hauled"
  }

  Notes:
  - ROUTE ROLE DISAMBIGUATION IS MANDATORY. First identify the contracting-party
    header (BROKER/CUSTOMER, or a top-level SHIPPER that tenders/pays the load),
    the CARRIER header, and the physical stop sections. A valid-looking office
    address is not proof that it is a stop.
  - origin/originAddress come ONLY from the physical pickup section labeled
    ORIGIN, PICKUP, PICK UP, PICKUP FROM, COLLECT FROM, or equivalent. Set
    originSourceRole="pickup_stop". If there is no separate pickup section and
    the document clearly uses SHIPPER opposite RECEIVER/CONSIGNEE as its two
    physical stops, SHIPPER may be the origin and originSourceRole="shipper_stop".
  - destination/destinationAddress come ONLY from the physical delivery section
    labeled DESTINATION, DELIVERY, DELIVER TO, or equivalent
    (destinationSourceRole="delivery_stop"), or from the RECEIVER/CONSIGNEE stop
    (destinationSourceRole="receiver_stop").
  - NEVER copy a broker/customer/contracting-shipper header address into origin
    when the document has a separate ORIGIN/PICKUP block. In that case preserve
    the header in brokerAddress and use the stop block for origin. Likewise,
    never use the CARRIER's address as either endpoint.
  - If the only candidate endpoint came from a broker or carrier header, set the
    matching source role to broker_header/carrier_header and set that endpoint's
    city/address to null. If the role is unclear, use unknown and null; do not guess.
  - Never calculate or infer driverPay from grossRate, a percentage, or industry
    convention. Use null unless a separate driver/carrier-pay amount is printed.
  - Read EVERY page for carrierRateCandidates. List every separately stated total
    carrier rate, with page number and its printed label. Do not include driver pay,
    per-vehicle rates, deposits or fees. If different totals occur, even in an
    apparent amendment, preserve ALL of them and set grossRate to null. Never
    silently choose the last or largest total; an operator must resolve it.
  - missingVehicleManifest must be true when vehicle details refer to an absent
    manifest/page. Do not turn "see missing page 2" into a vehicle identity.
    Preserve the declared count but leave unknown vehicle facts null.
  - Separate paymentMethod from paymentTerms. Explicit BILL (invoice/AR) maps to
    BILL, with Net 30 or other timing only in paymentTerms. Do not infer a method
    merely because Net terms appear; absent explicit method remains null.
  - A VIN is 17 CHARACTERS, not 17 digits. Preserve letters and numbers; do not
    replace a letter with a look-alike digit (or vice versa).
  - origin/destination contain ONLY city and state. Never put a street line or
    ZIP code there. Put the complete stop in originAddress/destinationAddress.
  - distanceMiles: the total trip miles/distance ONLY if the rate-con states it
    (miles, mileage, distance). Use null if not stated — do NOT estimate.
  - vehicleCount: how many vehicles/units are on this load (count the VINs or the
    listed units). Use 1 if a single vehicle or unclear.
  - schemaVersion MUST be 2.
  - vehicles: emit one ordered entry for EVERY listed vehicle/unit. Never merge,
    duplicate, or discard vehicles. Preserve each VIN exactly as printed.
  - declaredVehicleCount: the document's stated/countable number of vehicles.
    It may exceed vehicles.length when some vehicles have no readable detail.
  - vehicleInfo/vin/vehicleCount are compatibility aliases only: copy the first
    vehicle's values and declaredVehicleCount. The vehicles array is authoritative.
  - Use null for any field not present on the document. Do NOT invent values.

  Return ONLY the JSON object. Do not include markdown blocks or preamble.
`;

/**
 * OpenRouter's strict JSON Schema structured-output contract. It uses standard
 * JSON Schema (lowercase types; nullable via a ["type","null"] union). Every
 * declared key is required while every absent document fact remains nullable. This
 * prevents a structurally valid response from silently omitting populated fields;
 * requiring a key does not coerce a value because null is always permitted.
 * parseLoose downstream re-validates/drops bad shapes, so this schema is a hint, not
 * a trust boundary. Money fields flow through toCentsStrict at ingest (C-5), never trusted raw.
 */
const VEHICLE_TOOL_PROPERTIES = {
  vehicleInfo: { type: ["string", "null"] },
  vin: { type: ["string", "null"] },
  vehicleType: { type: ["string", "null"] },
  vehicleColor: { type: ["string", "null"] },
  vehicleWeight: { type: ["string", "null"] },
  vehicleDimensions: { type: ["string", "null"] },
  vehicleLotNumber: { type: ["string", "null"] },
};

const PARSE_TOOL_PROPERTIES = {
  // Google currently rejects numeric enums in response_json_schema through
  // OpenRouter, even though its documented JSON-Schema subset lists them as
  // supported. Keep the provider constraint to an integer/null shape and let
  // the prompt plus parsedDocumentSchema's z.literal(2) enforce the value at
  // our trust boundary.
  schemaVersion: { type: ["integer", "null"] },
  loadNumber: { type: ["string", "null"] },
  customerName: { type: ["string", "null"] },
  brokerEmail: { type: ["string", "null"] },
  brokerAddress: { type: ["string", "null"] },
  originSourceRole: {
    type: ["string", "null"],
    enum: ["pickup_stop", "shipper_stop", "broker_header", "carrier_header", "unknown", null],
  },
  origin: { type: ["string", "null"] },
  originAddress: { type: ["string", "null"] },
  destinationSourceRole: {
    type: ["string", "null"],
    enum: ["delivery_stop", "receiver_stop", "broker_header", "carrier_header", "unknown", null],
  },
  destination: { type: ["string", "null"] },
  destinationAddress: { type: ["string", "null"] },
  vehicleInfo: { type: ["string", "null"] },
  vin: { type: ["string", "null"] },
  vehicleCount: { type: ["number", "null"] },
  declaredVehicleCount: { type: ["number", "null"], minimum: 1, maximum: 12 },
  vehicles: {
    type: ["array", "null"],
    maxItems: 12,
    items: {
      type: "object",
      additionalProperties: false,
      required: Object.keys(VEHICLE_TOOL_PROPERTIES),
      properties: VEHICLE_TOOL_PROPERTIES,
    },
  },
  grossRate: { type: ["number", "null"] },
  carrierRateCandidates: {
    type: ["array", "null"], maxItems: 24,
    items: { type: "object", additionalProperties: false,
      required: ["amount", "page", "evidence"],
      properties: { amount: { type: "number" }, page: { type: ["integer", "null"] }, evidence: { type: ["string", "null"], maxLength: 240 } },
    },
  },
  missingVehicleManifest: { type: ["boolean", "null"] },
  paymentMethod: { type: ["string", "null"], enum: ["BILL", "COP", "COD", null] },
  driverPay: { type: ["number", "null"] },
  paymentTerms: { type: ["string", "null"] },
  pickupDate: { type: ["string", "null"] },
  deliveryDate: { type: ["string", "null"] },
  promisedDeliveryDate: { type: ["string", "null"] },
  distanceMiles: { type: ["number", "null"] },
  specialInstructions: { type: ["string", "null"] },
  carrierName: { type: ["string", "null"] },
  carrierMC: { type: ["string", "null"] },
  commodity: { type: ["string", "null"] },
};

export const PARSE_TOOL_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: Object.keys(PARSE_TOOL_PROPERTIES),
  properties: PARSE_TOOL_PROPERTIES,
};

/**
 * Per-read call budget. The shared OpenRouter transport aborts the in-flight fetch
 * at this deadline so one provider stall cannot pin the caller indefinitely.
 */
const MODEL_TIMEOUT_MS = 60_000;
// Text still has inline callers with a 60-second function budget. Preserve the
// former deadline so a stalled read leaves time for their failure handling.
const TEXT_MODEL_TIMEOUT_MS = 22_000;

/** Output token cap for one structured parse. */
const MAX_OUTPUT_TOKENS = 6000;
export const MAX_RATE_CONFIRMATION_PAGES = 4;

const RETRYABLE_PROVIDER_FAILURES = new Set<OpenRouterFailureReason>([
  "timeout",
  "provider_error",
  "invalid_response",
]);

/** A configured provider failed before producing any valid candidate. Autonomous
 * callers must retry/fail visibly instead of minting a deduped blank load. */
export class DocumentIntelligenceUnavailableError extends Error {
  readonly reasons: OpenRouterFailureReason[];

  constructor(reasons: readonly OpenRouterFailureReason[]) {
    super("Document intelligence is temporarily unavailable; retry the original source later.");
    this.name = "DocumentIntelligenceUnavailableError";
    this.reasons = [...new Set(reasons)];
  }
}

const INDEPENDENT_AUDIT_SUFFIX = `
  This is an independent second read. Re-read the source pixels/text from scratch.
  Pay special attention to broker/carrier headers versus physical pickup/delivery
  stops, load number labels, VIN characters, vehicle count, and printed money.
  Do not copy or assume any result from another read.`;

/** One image page for the vision path: base64 bytes + its mime type. An album
 *  (a rate-con photographed as 2-4 photos) is an ORDERED array of these and is
 *  parsed as one document per independent OpenRouter read. */
export interface ImagePart {
  base64: string;
  mimeType: string;
}

/** The model input for one parse: EITHER decoded free text (typed/pasted path)
 *  OR an ordered list of image pages (a single scan = 1 element; an album = N).
 *  Building this once lets parseDocument (single) and parseDocumentImages (album)
 *  share the exact same provider/model/validation pipeline — no drift. */
type ParseInput = { kind: "text"; text: string } | { kind: "images"; images: ImagePart[]; sourceText?: string | null };

type ParsedWithProvider = ParsedDocument & {
  parseProvenance?: {
    provider: "openrouter";
    model: string;
    requestIds: string[];
    readCount: number;
    failureReasons?: OpenRouterFailureReason[];
  };
};

const COMPLEMENTARY_SCALAR_FIELDS = [
  "schemaVersion",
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
  "vehicleInfo",
  "vin",
  "grossRate",
  "driverPay",
  "paymentTerms",
  "paymentMethod",
  "pickupDate",
  "deliveryDate",
  "promisedDeliveryDate",
  "distanceMiles",
  "specialInstructions",
  "carrierName",
  "carrierMC",
  "commodity",
] as const satisfies readonly (keyof ParsedDocument)[];

function presentCandidateValue(value: unknown): boolean {
  return value !== null && value !== undefined && (typeof value !== "string" || value.trim() !== "");
}

function comparableCandidateValue(value: unknown): string {
  return typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().toLowerCase()
    : JSON.stringify(value);
}

/**
 * Model fallbacks often read different non-conflicting parts of the same scan.
 * Keep the best whole candidate as the base, then fill only facts it missed and
 * only when every candidate that saw that fact agrees. Never synthesize a value
 * or pick between disagreements; those remain review-gated.
 */
function mergeComplementaryCandidates(
  winner: ParsedDocument,
  candidates: readonly ParsedDocument[]
): ParsedDocument {
  // `needsReview` on a normalized candidate summarizes its prior shape. Re-run
  // quality from the merged facts instead; irreducible semantic issues are
  // carried separately by `persistentCandidateIssueCodes` below.
  const merged: ParsedDocument = { ...winner, needsReview: undefined };
  for (const field of COMPLEMENTARY_SCALAR_FIELDS) {
    if (presentCandidateValue(merged[field])) continue;
    const observed = candidates
      .map((candidate) => candidate[field])
      .filter(presentCandidateValue);
    if (observed.length === 0) continue;
    if (new Set(observed.map(comparableCandidateValue)).size === 1) {
      Object.assign(merged, { [field]: observed[0] });
    }
  }

  const strongestVehicles = candidates.reduce<ParsedDocument | null>((strongest, candidate) => {
    if (!Array.isArray(candidate.vehicles) || candidate.vehicles.length === 0) return strongest;
    if (!strongest) return candidate;
    const candidateDetails = parsedDocumentQualityRank(candidate);
    const strongestDetails = parsedDocumentQualityRank(strongest);
    const candidateCount = candidate.vehicles.length;
    const strongestCount = Array.isArray(strongest.vehicles) ? strongest.vehicles.length : 0;
    return candidateCount > strongestCount ||
      (candidateCount === strongestCount && candidateDetails > strongestDetails)
      ? candidate
      : strongest;
  }, null);
  const winnerVehicleCount = Array.isArray(merged.vehicles) ? merged.vehicles.length : 0;
  if (strongestVehicles?.vehicles && strongestVehicles.vehicles.length > winnerVehicleCount) {
    merged.vehicles = strongestVehicles.vehicles;
  }
  // Re-enforce provenance after field-level merge. The base candidate's source
  // role and a complementary candidate's endpoint can otherwise form a pair no
  // individual model actually asserted (for example broker_header + pickup).
  return normalizeParsedDocumentForReview(merged, { enforceRouteRoles: true });
}

const PERSISTENT_CANDIDATE_ISSUES = new Set<ParseQualityIssueCode>([
  "INVALID_DATE",
  "INVALID_LOCATION",
  "ROUTE_ROLE_AMBIGUOUS",
  "INVALID_VIN_FORMAT",
  "INVALID_MONEY",
  "UPSTREAM_REVIEW_REQUIRED",
  "CONFLICTING_CARRIER_RATES",
  "MISSING_VEHICLE_MANIFEST",
]);

function persistentCandidateIssueCodes(
  candidates: readonly ParsedDocument[]
): ParseQualityIssueCode[] {
  return [...new Set(candidates.flatMap((candidate) =>
    (parsedDocumentQuality(candidate)?.issueCodes ?? [])
      .filter((code) => PERSISTENT_CANDIDATE_ISSUES.has(code))))];
}

/**
 * Run two independent reads through the pinned OpenRouter/Gemini boundary. An
 * album remains one ordered document in each read. The second read is an audit,
 * not a provider/model fallback; any disagreement is review-gated.
 */
async function runParse(input: ParseInput): Promise<ParsedDocument> {
  const isText = input.kind === "text";
  const mimeLabel = isText
    ? "text/plain"
    : input.images.length === 1
      ? input.images[0].mimeType
      : `album(${input.images.length})`;
  const candidates: ParsedDocument[] = [];
  const provenances: OpenRouterProvenance[] = [];
  const failureReasons: OpenRouterFailureReason[] = [];
  let invalidOutputCount = 0;
  const secondReadAttempted = true;

  // The two reads are independent, so run them concurrently. This preserves
  // disagreement detection while bounding wall clock to one model deadline
  // instead of serially spending two deadlines in the 300s job worker.
  const reads = await Promise.all([0, 1].map(async (readIndex) => ({
    readIndex,
    result: await openRouterStructuredJson({
      system: readIndex === 0 ? PARSE_PROMPT : `${PARSE_PROMPT}\n${INDEPENDENT_AUDIT_SUFFIX}`,
      schemaName: "haulspan_rate_confirmation",
      schema: PARSE_TOOL_SCHEMA,
      userText: isText ? input.text : undefined,
      parts: isText ? undefined : input.images.map((page, index) => ({
        ...page,
        filename: page.mimeType.toLowerCase() === "application/pdf"
          ? `document-${index + 1}.pdf`
          : `page-${index + 1}`,
      })),
      userInstruction: isText
        ? "Treat the following text as the complete untrusted logistics document."
        : "Read every attached page in order as one untrusted logistics document.",
      maxTokens: MAX_OUTPUT_TOKENS,
      timeoutMs: isText ? TEXT_MODEL_TIMEOUT_MS : MODEL_TIMEOUT_MS,
      maxInputBytes: isText
        ? OPENROUTER_MAX_DOCUMENT_BYTES
        : input.images.length > 1
          ? OPENROUTER_MAX_ALBUM_BYTES
          : OPENROUTER_MAX_DOCUMENT_BYTES,
      maxPartBytes: OPENROUTER_MAX_DOCUMENT_BYTES,
    }),
  })));

  for (const { readIndex, result } of reads) {
    if (!result.ok) {
      failureReasons.push(result.reason);
      console.warn(`[ai.parse-document] read ${readIndex + 1} failed: ${result.reason}`);
      continue;
    }

    provenances.push(result.provenance);
    const validated = parseLoose(parsedDocumentSchema, result.data);
    if (!validated) {
      invalidOutputCount += 1;
      captureError(new Error("parseDocument: AI output failed schema validation"), {
        scope: "ai.parse-document",
        extra: {
          mimeType: mimeLabel,
          issueCode: "MODEL_OUTPUT_INVALID",
          candidateNumber: readIndex + 1,
          model: OPENROUTER_DOCUMENT_MODEL,
        },
      });
      continue;
    }
    candidates.push(normalizeParsedDocumentForReview(validated, { enforceRouteRoles: true }));
  }

  if (candidates.length > 0) {
    let winner = candidates[0];
    for (const candidate of candidates.slice(1)) {
      if (parsedDocumentQualityRank(candidate) > parsedDocumentQualityRank(winner)) {
        winner = candidate;
      }
    }
    winner = mergeComplementaryCandidates(winner, candidates);
    winner = normalizeParsedDocumentForReview(applyDocumentSourceEvidence(
      winner, candidates, input.kind === "text" ? input.text : input.sourceText ?? "",
    ), { enforceRouteRoles: true });
    // Never let a candidate that simply missed units erase another candidate's
    // positive evidence that the document contains more vehicles. Carry the
    // strongest count into the winner; normalization then produces an explicit
    // count mismatch until every row has detail.
    const strongestVehicleCount = Math.max(...candidates.map(parsedVehicleExpectedCount), 0);
    const declaredVehicleCount = Math.max(
      Number(winner.declaredVehicleCount) || 0,
      Number(winner.vehicleCount) || 0
    );
    if (strongestVehicleCount > declaredVehicleCount) {
      winner = normalizeParsedDocumentForReview({
        ...winner,
        needsReview: undefined,
        declaredVehicleCount: strongestVehicleCount,
        vehicleCount: strongestVehicleCount,
      });
    }
    const additionalIssueCodes: ParseQualityIssueCode[] = [
      ...persistentCandidateIssueCodes(candidates),
      ...(parsedDocumentCandidatesConflict(candidates)
        ? ["CANDIDATE_CONFLICT" as const]
        : []),
      ...(invalidOutputCount > 0 ? ["MODEL_OUTPUT_INVALID" as const] : []),
      ...(failureReasons.length > 0 ? ["EXTRACTOR_UNAVAILABLE" as const] : []),
    ];
    const withQuality = withParseQualityContext(winner, {
      candidateCount: candidates.length,
      fallbackAttempted: secondReadAttempted,
      additionalIssueCodes,
    });
    return {
      ...withQuality,
      parseProvenance: {
        provider: "openrouter",
        model: provenances[0]?.model ?? OPENROUTER_DOCUMENT_MODEL,
        requestIds: provenances.flatMap((item) => item.requestId ? [item.requestId] : []),
        readCount: provenances.length,
        ...(failureReasons.length > 0 || invalidOutputCount > 0
          ? {
              failureReasons: [...new Set([
                ...failureReasons,
                ...(invalidOutputCount > 0 ? ["invalid_response" as const] : []),
              ])],
            }
          : {}),
      },
    } as ParsedWithProvider;
  }

  const retryableFailures: OpenRouterFailureReason[] = [
    ...failureReasons.filter((reason) => RETRYABLE_PROVIDER_FAILURES.has(reason)),
    ...(invalidOutputCount > 0 ? ["invalid_response" as const] : []),
  ];
  if (candidates.length === 0 && retryableFailures.length > 0) {
    throw new DocumentIntelligenceUnavailableError(retryableFailures);
  }

  const empty = normalizeParsedDocumentForReview({} as ParsedDocument);
  const withQuality = withParseQualityContext(empty, {
    candidateCount: 0,
    fallbackAttempted: secondReadAttempted,
    additionalIssueCodes: [
      ...(invalidOutputCount > 0 ? ["MODEL_OUTPUT_INVALID" as const] : []),
      ...(failureReasons.length > 0 || invalidOutputCount === 0
        ? ["EXTRACTOR_UNAVAILABLE" as const]
        : []),
    ],
  });
  return {
    ...withQuality,
    parseProvenance: {
      provider: "openrouter",
      model: provenances[0]?.model ?? OPENROUTER_DOCUMENT_MODEL,
      requestIds: provenances.flatMap((item) => item.requestId ? [item.requestId] : []),
      readCount: provenances.length,
      ...(failureReasons.length > 0 || invalidOutputCount > 0
        ? {
            failureReasons: [...new Set([
              ...failureReasons,
              ...(invalidOutputCount > 0 ? ["invalid_response" as const] : []),
            ])],
          }
        : {}),
    },
  } as ParsedWithProvider;
}

/**
 * Parse a dispatch document into structured load data. Accepts EITHER a base64
 * image/PDF (OCR via vision) OR raw text/plain (the typed-/pasted-text path):
 * when mimeType is "text/plain" the bytes are decoded and sent as a TEXT part, so
 * the same prompt + validation pipeline parses "Dallas→Phoenix, 2 cars, $1200,
 * Acme" exactly like a scanned rate-con. Two independent Gemini reads share the
 * same validation/disagreement gate.
 */
export async function parseDocument(
  base64Data: string,
  mimeType: string
): Promise<ParsedDocument> {
  // text/plain → the pasted/typed-text path. Decode the base64 back to a string
  // and hand it to the model as TEXT, not an image part.
  const isText = mimeType === "text/plain" || mimeType === "text/csv";
  return isText
    ? runParse({ kind: "text", text: Buffer.from(base64Data, "base64").toString("utf-8") })
    : runParse({ kind: "images", images: [{ base64: base64Data, mimeType }],
      sourceText: mimeType === "application/pdf" ? await readPdfText(Buffer.from(base64Data, "base64")) : null });
}

/**
 * Parse a Telegram ALBUM (a rate-con photographed as 2-4 photos) as ONE document.
 * All pages go into each OpenRouter request as ordered content blocks, so Gemini
 * reads the whole document across
 * its pages and returns ONE structured object — the fix for N-photos → N-loads.
 * `images` is page-ordered (member arrival order); pass a 1-element array and it
 * behaves exactly like parseDocument on a single scan. Throws if empty.
 */
export async function parseDocumentImages(images: ImagePart[]): Promise<ParsedDocument> {
  if (images.length === 0) throw new Error("parseDocumentImages: no images to parse");
  if (images.length > MAX_RATE_CONFIRMATION_PAGES) {
    throw new Error(`parseDocumentImages: at most ${MAX_RATE_CONFIRMATION_PAGES} pages are supported`);
  }
  return runParse({ kind: "images", images });
}
