/**
 * Pure form-default helpers for LoadReviewForm, extracted out of the component
 * file (src/components/ingestion/load-review-form.tsx) to stay under the LOC
 * ceiling (docs/ENGINEERING_STANDARDS.md "Limits"). No React/hook dependency —
 * these are plain functions over ParsedDocument/LoadFormInput, safe to unit
 * test in isolation.
 */
import { toDayStringInTimeZone } from "@/lib/date-utils";
import { formatMoneyOnBlur, normalizeVinInput } from "@/lib/form-format";
import { MAX_ORDER_VEHICLES } from "@/lib/p6/vehicle-contract";
import { parsedPaymentInstructions } from "@/lib/ingestion/document-review";
import type { ParsedDocument, LoadFormInput, LoadFormValues } from "@/lib/validation";
import type { FieldErrors } from "react-hook-form";

/** Build RHF default values from a parsed doc (or blanks for manual entry). The
 *  Week-Board prefill seeds pickupDate/driverId; a parsed rate-con's own values
 *  win over the prefill (the document is the source of truth), matching the old
 *  `aiData?.x ?? defaultPickupDate` precedence.
 *
 *  pickupDate defaults to TODAY for a truly manual entry. A parsed document
 *  whose pickup date was unreadable stays blank and must be reviewed; silently
 *  calling it today would turn extraction uncertainty into persisted schedule
 *  data. Week-cell prefill remains explicit operator intent. deliveryDate is the ACTUAL
 *  delivery timestamp used by settlements and cycle metrics; it therefore stays
 *  blank unless the document or operator explicitly provides it. Precedence:
 *  parsed value > Week-Board prefill (pickupDate only) > manual local business day — never
 *  clobbers a value that came from somewhere with real intent.
 *
 *  An explicitly printed payment method is prefilled for review. Ordinary Net
 *  terms do not imply a method; manual entries still require the operator's choice. */
export function defaultsFrom(
  aiData: ParsedDocument | null,
  prefill: { driverId?: string; pickupDate?: string } | undefined,
  options: { now?: Date; timeZone?: string } = {}
): LoadFormInput {
  const s = (v: unknown) => (v == null ? "" : String(v));
  const fallbackDay = toDayStringInTimeZone(
    options.now ?? new Date(),
    options.timeZone ?? "America/New_York"
  );
  const parsedVehicles = Array.isArray(aiData?.vehicles) && aiData.vehicles.length > 0
    ? aiData.vehicles.map((vehicle) => ({
        vehicleInfo: s(vehicle.vehicleInfo),
        rawVin: normalizeVinInput(s(vehicle.rawVin ?? vehicle.vin)),
        vehicleType: s(vehicle.vehicleType),
        vehicleColor: s(vehicle.vehicleColor),
        vehicleWeight: s(vehicle.vehicleWeight),
        vehicleDimensions: s(vehicle.vehicleDimensions),
        vehicleLotNumber: s(vehicle.vehicleLotNumber),
      }))
    : [{
        vehicleInfo: s(aiData?.vehicleInfo),
        rawVin: normalizeVinInput(s(aiData?.vin)),
        vehicleType: "",
        vehicleColor: "",
        vehicleWeight: "",
        vehicleDimensions: "",
        vehicleLotNumber: "",
      }];
  const declaredCount = Number(aiData?.declaredVehicleCount ?? aiData?.vehicleCount ?? 1);
  const desiredCount = Number.isInteger(declaredCount)
    ? Math.min(MAX_ORDER_VEHICLES, Math.max(parsedVehicles.length, declaredCount, 1)) : parsedVehicles.length;
  while (parsedVehicles.length < desiredCount) {
    parsedVehicles.push({ vehicleInfo: "", rawVin: "",
      vehicleType: "",
      vehicleColor: "",
      vehicleWeight: "",
      vehicleDimensions: "",
      vehicleLotNumber: "",
    });
  }
  return {
    customerName: s(aiData?.customerName),
    loadNumber: s(aiData?.loadNumber),
    vehicles: parsedVehicles,
    vehicleRemovalReason: "",
    sourceReviewReason: "",
    origin: s(aiData?.origin),
    destination: s(aiData?.destination),
    originAddress: s(aiData?.originAddress),
    destinationAddress: s(aiData?.destinationAddress),
    pickupDate: s(aiData?.pickupDate) || s(prefill?.pickupDate) || (aiData ? "" : fallbackDay),
    deliveryDate: s(aiData?.deliveryDate),
    promisedDeliveryDate: s(aiData?.promisedDeliveryDate),
    distanceMiles: aiData?.distanceMiles != null ? String(aiData.distanceMiles) : "",
    driverId: prefill?.driverId ?? "",
    grossRate: aiData?.grossRate != null ? formatMoneyOnBlur(String(aiData.grossRate)) : "",
    driverPay: aiData?.driverPay != null ? formatMoneyOnBlur(String(aiData.driverPay)) : "",
    ...parsedPaymentInstructions(aiData),
    carrierMC: s(aiData?.carrierMC),
    specialInstructions: s(aiData?.specialInstructions),
  };
}

/** paymentTerms autofill only overwrites a field that's empty or still holds the
 *  last broker-autofilled value — never a value the OCR pulled or the human typed.
 *  (Kept from the sidebar's shouldOverwriteTerms.) */
export function shouldOverwriteTerms(current: string, lastAuto: string): boolean {
  const c = current.trim();
  return c === "" || c === lastAuto.trim();
}

/**
 * Carrier payment terms offered by the Add Load review form. Keep the stored
 * value identical to the visible label: downstream due-date math can then
 * distinguish business-day terms from calendar-day `Net X` terms without a
 * second display↔wire mapping.
 *
 * "Other…" remains an explicit escape hatch for a genuinely unusual broker
 * term and for an OCR/autofill value outside this list. It is UI state only and
 * must never be persisted as `paymentTerms`.
 */
export const PAYMENT_TERMS_PRESETS = [
  "Immediately",
  "2 business days (Quick Pay)",
  "5 business days",
  "7 business days",
  "10 business days",
  "15 business days",
  "20 business days",
  "30 business days",
  "45 business days",
  "60 business days",
  "Net 7",
  "Net 10",
  "Net 15",
  "Net 30",
  "Net 45",
  "Net 60",
  "Net 90",
] as const;
export const PAYMENT_TERMS_OTHER = "Other…";

export type PaymentTermsPreset = (typeof PAYMENT_TERMS_PRESETS)[number];

/**
 * The Select value for a stored/form value. Blank stays genuinely unselected;
 * a custom or parsed value selects the escape hatch while the companion input
 * continues to show the original text verbatim.
 */
export function paymentTermsSelectValue(
  fieldValue: string
): PaymentTermsPreset | typeof PAYMENT_TERMS_OTHER | undefined {
  if (fieldValue.trim() === "") return undefined;
  return (PAYMENT_TERMS_PRESETS as readonly string[]).includes(fieldValue)
    ? (fieldValue as PaymentTermsPreset)
    : PAYMENT_TERMS_OTHER;
}

/**
 * Submit-edge normalization: preset strings are already canonical, while a
 * custom/OCR term is preserved and only surrounding whitespace is removed.
 * The UI sentinel is rejected so it can never become an operational term.
 */
export function normalizePaymentTermsValue(fieldValue: string): string {
  const trimmed = fieldValue.trim();
  return trimmed === PAYMENT_TERMS_OTHER ? "" : trimmed;
}

/** Resolve one dropdown selection without erasing an existing custom/OCR term. */
export function paymentTermsValueAfterSelection(
  currentValue: string,
  selectedValue: string
): string {
  if (selectedValue !== PAYMENT_TERMS_OTHER) return selectedValue;
  return paymentTermsSelectValue(currentValue) === PAYMENT_TERMS_OTHER
    ? currentValue
    : "";
}

// Human labels for every LoadFormValues key the review form can show an inline
// error on — used by the onInvalid summary toast (CHANGE 1) so a dispatcher who
// submits with an off-screen error sees which field(s), not just "invalid form".
const FIELD_LABELS: Partial<Record<keyof LoadFormValues, string>> = {
  customerName: "Customer / Broker",
  loadNumber: "Load / Order ID",
  origin: "Origin",
  destination: "Destination",
  originAddress: "Pickup address",
  destinationAddress: "Delivery address",
  pickupDate: "Pickup date",
  deliveryDate: "Delivery date",
  promisedDeliveryDate: "Promised deliver-by",
  distanceMiles: "Miles",
  driverId: "Operator",
  grossRate: "Gross rate",
  driverPay: "Driver pay",
  paymentTerms: "Payment terms",
  paymentMethod: "Payment method",
  carrierMC: "Carrier MC#",
  specialInstructions: "Special instructions",
  sourceReviewReason: "Source verification note",
};
const VEHICLE_FIELD_LABELS: Record<string, string> = {
  vehicleInfo: "Year/make/model",
  rawVin: "VIN",
  vehicleType: "Type",
  vehicleColor: "Color",
  vehicleWeight: "Weight",
  vehicleDimensions: "Dimensions",
  vehicleLotNumber: "Lot number",
};

/** Flatten RHF's nested FieldErrors into human-readable labels for the onInvalid
 *  toast (CHANGE 1) — "Vehicle 1 VIN" instead of a silent no-op submit. Only
 *  reads WHICH fields errored (not their messages — the inline Field error
 *  already shows the message once scrolled into view). */
export function invalidFieldLabels(errors: FieldErrors<LoadFormInput>): string[] {
  const labels: string[] = [];
  for (const key of Object.keys(errors) as (keyof LoadFormInput)[]) {
    if (key === "vehicles") {
      const rows = errors.vehicles;
      if (Array.isArray(rows)) {
        rows.forEach((row, index) => {
          if (!row) return;
          for (const vKey of Object.keys(row)) {
            const label = VEHICLE_FIELD_LABELS[vKey] ?? vKey;
            labels.push(`Vehicle ${index + 1} ${label}`);
          }
        });
      }
      continue;
    }
    const label = FIELD_LABELS[key as keyof LoadFormValues];
    if (label) labels.push(label);
  }
  return labels;
}
