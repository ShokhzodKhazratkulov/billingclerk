/**
 * Client-safe validation for the Trip planning-candidate form.
 *
 * ZERO SERVER IMPORTS (C-8): money, the vehicle bound, and the compensation
 * ceiling are pure modules; nothing here touches db/with-org/qbo/pg.
 *
 * Every refusal carries the exact message the dispatcher must read. The modal
 * renders one message per field and a form-level summary, so a rejected submit
 * can never look like a no-op (defect class: silent invalid-submit).
 */
import { normalizeDollarInput, toCents, type Cents } from "@/lib/money";
import { MAX_ORDER_VEHICLES } from "@/lib/p6/vehicle-contract";
import { TRIP_COMPENSATION_DB_INT_MAX } from "./compensation";
import type { TripLocationSelection } from "./location-search-contract";

export const TRIP_CANDIDATE_LABEL_MAX = 120;
export const TRIP_CANDIDATE_REFERENCE_MAX = 191;
export const TRIP_CANDIDATE_NOTES_MAX = 2_000;

/** Exactly the wire shape of the create/update contracts. */
export interface TripCandidateDraft {
  label: string;
  reference: string | null;
  notes: string | null;
  pickupReceipt: string;
  deliveryReceipt: string;
  capacityUnits: number;
  provisionalGrossCents: Cents | null;
}

/** Field ids double as DOM ids so the first issue can be focused. */
export type TripCandidateFieldId =
  | "trip-candidate-label"
  | "trip-candidate-pickup"
  | "trip-candidate-delivery"
  | "trip-candidate-vehicles"
  | "trip-candidate-gross"
  | "trip-candidate-reference"
  | "trip-candidate-notes";

export interface TripCandidateFormIssue {
  field: TripCandidateFieldId;
  message: string;
}

export interface TripCandidateFormValues {
  label: string;
  reference: string;
  notes: string;
  pickup: TripLocationSelection | null;
  delivery: TripLocationSelection | null;
  vehicleCount: string;
  gross: string;
}

export type TripCandidateFormResult =
  | { ok: true; draft: TripCandidateDraft }
  | { ok: false; issues: TripCandidateFormIssue[] };

/** Errors shown while typing; the rest appear once a submit is attempted. */
export const TRIP_CANDIDATE_LIVE_FIELDS: readonly TripCandidateFieldId[] = [
  "trip-candidate-gross",
  "trip-candidate-vehicles",
];

/**
 * A temporary selection has several distinct causes and they need different
 * next actions. Telling a dispatcher to "search the street address" when the
 * street address itself failed for a provider reason is worse than silence.
 */
function temporaryReason(
  value: TripLocationSelection,
  label: "Pickup" | "Delivery"
): string {
  switch (value.permanent) {
    case "address_too_long":
      return `${label} came back with an address too long for Haulspan to store durably. Choose another result for this stop.`;
    case "not_confirmed":
    case "provider_unreadable":
      return `Mapbox could not confirm this exact ${label.toLowerCase()} address for durable storage — try again or choose another result.`;
    case "no_address":
      return `${label} resolved to a city or point of interest, which Mapbox licenses for temporary planning only. Search the full street address and select it to save this candidate.`;
    default:
      // No advisory (e.g. a selection rebuilt from a stored candidate).
      return `${label} is not stored durably yet. Search this stop again and select a full street address.`;
  }
}

function locationIssue(
  value: TripLocationSelection | null,
  field: "trip-candidate-pickup" | "trip-candidate-delivery",
  label: "Pickup" | "Delivery"
): TripCandidateFormIssue | null {
  if (!value) {
    return {
      field,
      message: `${label} is required. Search and select a Mapbox result so route miles are measured, not guessed.`,
    };
  }
  // `storage` comes from the signed receipt and is the only authority; the
  // advisory below only chooses which explanation to show.
  if (value.storage !== "permanent") {
    return { field, message: temporaryReason(value, label) };
  }
  return null;
}

/**
 * Single authority for "can this candidate be saved". Returns the exact draft
 * the create/update contracts accept, or every user-visible reason it cannot.
 */
export function evaluateTripCandidateForm(
  values: TripCandidateFormValues
): TripCandidateFormResult {
  const issues: TripCandidateFormIssue[] = [];
  const label = values.label.trim();
  const reference = values.reference.trim();
  const notes = values.notes.trim();

  if (label.length === 0) {
    issues.push({
      field: "trip-candidate-label",
      message: "Enter a candidate name so this record is recognizable on the bench.",
    });
  } else if (label.length > TRIP_CANDIDATE_LABEL_MAX) {
    issues.push({
      field: "trip-candidate-label",
      message: `Candidate name must be ${TRIP_CANDIDATE_LABEL_MAX} characters or fewer.`,
    });
  }

  const pickupIssue = locationIssue(values.pickup, "trip-candidate-pickup", "Pickup");
  if (pickupIssue) issues.push(pickupIssue);
  const deliveryIssue = locationIssue(values.delivery, "trip-candidate-delivery", "Delivery");
  if (deliveryIssue) issues.push(deliveryIssue);

  const vehicles = Number(values.vehicleCount);
  const vehicleCountValid = Number.isSafeInteger(vehicles) &&
    vehicles >= 1 && vehicles <= MAX_ORDER_VEHICLES;
  if (!vehicleCountValid) {
    issues.push({
      field: "trip-candidate-vehicles",
      message: `Enter 1–${MAX_ORDER_VEHICLES} trailer spots.`,
    });
  }

  // Money boundary (C-5): a partially readable amount is rejected, never
  // rescued to a number, and the stored value stays integer cents.
  const normalizedGross = normalizeDollarInput(values.gross);
  const grossCents = normalizedGross == null || normalizedGross === ""
    ? null
    : toCents(normalizedGross);
  if (normalizedGross == null) {
    issues.push({
      field: "trip-candidate-gross",
      message: "Enter a complete dollar amount or leave it blank.",
    });
  } else if (grossCents != null && grossCents > TRIP_COMPENSATION_DB_INT_MAX) {
    issues.push({
      field: "trip-candidate-gross",
      message: "Provisional gross revenue is larger than Haulspan can store.",
    });
  }

  if (reference.length > TRIP_CANDIDATE_REFERENCE_MAX) {
    issues.push({
      field: "trip-candidate-reference",
      message: `Source reference must be ${TRIP_CANDIDATE_REFERENCE_MAX} characters or fewer.`,
    });
  }
  if (notes.length > TRIP_CANDIDATE_NOTES_MAX) {
    issues.push({
      field: "trip-candidate-notes",
      message: `Planning notes must be ${TRIP_CANDIDATE_NOTES_MAX.toLocaleString("en-US")} characters or fewer.`,
    });
  }

  if (issues.length > 0 || !values.pickup || !values.delivery) {
    return { ok: false, issues };
  }
  return {
    ok: true,
    draft: {
      label,
      reference: reference || null,
      notes: notes || null,
      pickupReceipt: values.pickup.receipt,
      deliveryReceipt: values.delivery.receipt,
      capacityUnits: vehicles,
      provisionalGrossCents: grossCents,
    },
  };
}

export function tripCandidateIssueFor(
  issues: readonly TripCandidateFormIssue[],
  field: TripCandidateFieldId
): string | null {
  return issues.find((issue) => issue.field === field)?.message ?? null;
}

/** Form-level headline; the per-field messages carry the detail. */
export function tripCandidateFormSummary(
  issues: readonly TripCandidateFormIssue[]
): string | null {
  if (issues.length === 0) return null;
  return issues.length === 1
    ? "This candidate can’t be saved yet — 1 field needs attention."
    : `This candidate can’t be saved yet — ${issues.length} fields need attention.`;
}
