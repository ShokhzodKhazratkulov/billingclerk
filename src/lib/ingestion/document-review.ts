/** Shared source-review rules. No server imports: form and persistence use the same facts. */
import { normalizeDollarInput, toNonnegativeCents, toCSVDecimal } from "@/lib/money";
import type { ParsedDocument } from "@/lib/validation";
import type { VehicleDetailInput } from "@/lib/p6/vehicle-contract";

const MISSING_DETAIL = /(?:\bsee\b.{0,30}\b(?:page|manifest)\b|\b(?:missing|absent|not included|not provided|unknown)\b)/i;

export function hasReviewedVehicleIdentity(vehicle: VehicleDetailInput): boolean {
  return [vehicle.rawVin ?? vehicle.vin, vehicle.vehicleInfo]
    .some((value) => Boolean(value?.trim()) && !MISSING_DETAIL.test(value!));
}

function carrierRates(input: unknown): unknown[] {
  if (!input || typeof input !== "object") return [];
  const values = (input as { carrierRateCandidates?: unknown }).carrierRateCandidates;
  return Array.isArray(values) ? values : [];
}

function carrierRateCents(value: unknown): number | null {
  if (!value || typeof value !== "object" || !("amount" in value)) return null;
  const raw = value.amount;
  if ((typeof raw !== "string" && typeof raw !== "number") || !normalizeDollarInput(raw)) return null;
  try { return toNonnegativeCents(raw); } catch { return null; }
}

export function hasInvalidCarrierRate(input: unknown): boolean {
  return carrierRates(input).some((rate) => carrierRateCents(rate) === null);
}

export function carrierRateValues(input: unknown): number[] {
  return [...new Set(carrierRates(input).map(carrierRateCents).filter((rate): rate is number => rate !== null))];
}

export function sourceReviewRequired(input: unknown): boolean {
  return carrierRateValues(input).length > 1 || paymentMethodValues(input).length > 1 || hasInvalidCarrierRate(input) || hasMissingManifest(input);
}

export function paymentMethodValues(input: unknown): NonNullable<ParsedDocument["paymentMethod"]>[] {
  if (!input || typeof input !== "object") return [];
  const observed = "paymentMethodCandidates" in input ? input.paymentMethodCandidates : [];
  const explicit = "paymentMethod" in input ? input.paymentMethod : null;
  const term = "paymentTerms" in input && typeof input.paymentTerms === "string"
    ? input.paymentTerms.trim().match(/^(BILL|COD|COP)\b/i)?.[1] : null;
  const values = [...(Array.isArray(observed) ? observed : []), explicit, term]
    .map((value) => typeof value === "string" ? value.trim().toUpperCase() : null);
  return [...new Set(values.filter((value): value is "BILL" | "COP" | "COD" => value === "BILL" || value === "COP" || value === "COD"))];
}

export function hasMissingManifest(input: unknown): boolean {
  return Boolean(input && typeof input === "object" && "missingVehicleManifest" in input && input.missingVehicleManifest === true);
}

/** Preserve every independently observed carrier TOTAL, even if both reads choose the same one. */
export function applyDocumentSourceEvidence(winner: ParsedDocument, candidates: readonly ParsedDocument[], sourceText = ""): ParsedDocument {
  const paymentMethodCandidates = [...new Set(candidates.flatMap((candidate) => {
    const method = parsedPaymentInstructions(candidate).paymentMethod;
    return [...paymentMethodValues(candidate), ...(method ? [method] : [])];
  }))];
  const rates = candidates.flatMap((candidate) => [
    ...(candidate.carrierRateCandidates ?? []),
    ...(candidate.grossRate != null ? [{ amount: candidate.grossRate, evidence: "Extracted carrier total" }] : []),
  ]);
  // Digital text is an independent source check, not another model vote. Only
  // explicitly labelled totals qualify; driver pay, deposits and unit rates do not.
  const totalPattern = /\b(?:total\s+carrier\s+(?:rate|pay)|carrier\s+total|total\s+(?:carrier\s+)?(?:rate|freight|charges))\s*[:=]?\s*\$?\s*(\d[\d,]*(?:\.\d{1,2})?)\b/gi;
  for (const match of sourceText.matchAll(totalPattern)) {
    rates.push({ amount: match[1], evidence: match[0].slice(0, 240) });
  }
  const unique = new Map<number, NonNullable<ParsedDocument["carrierRateCandidates"]>[number]>();
  const invalid: NonNullable<ParsedDocument["carrierRateCandidates"]> = [];
  for (const rate of rates) {
    const cents = carrierRateCents(rate);
    if (cents === null) invalid.push(rate);
    else unique.set(cents, { ...rate, amount: toCSVDecimal(cents) });
  }
  const missingVehicleManifest = candidates.some((candidate) => candidate.missingVehicleManifest ||
    candidate.vehicles?.some((vehicle) => MISSING_DETAIL.test(vehicle.vehicleInfo ?? ""))) ||
    /\bmanifest\b.{0,40}\b(?:missing|absent|not included)\b/i.test(sourceText);
  return {
    ...winner,
    paymentMethodCandidates,
    paymentMethod: paymentMethodCandidates.length > 1 ? null : winner.paymentMethod,
    carrierRateCandidates: [...invalid.slice(0, 1), ...unique.values()].slice(0, 24),
    grossRate: unique.size > 1 || invalid.length > 0 ? null : winner.grossRate,
    missingVehicleManifest,
  };
}

/** Seed a method only from an explicit method token; ordinary Net terms are insufficient. */
export function parsedPaymentInstructions(input: Pick<ParsedDocument, "paymentMethod" | "paymentTerms" | "paymentMethodCandidates"> | null): { paymentMethod: "" | "BILL" | "COD" | "COP"; paymentTerms: string } {
  const terms = input?.paymentTerms?.trim() ?? "";
  if (paymentMethodValues(input).length > 1) return { paymentMethod: "", paymentTerms: terms };
  const explicit = input?.paymentMethod?.trim().toUpperCase();
  const token = explicit || terms.match(/^\s*(BILL|COD|COP)\b/i)?.[1]?.toUpperCase();
  const paymentMethod = token === "BILL" || token === "COD" || token === "COP" ? token : "";
  const paymentTerms = paymentMethod && new RegExp(`^${paymentMethod}\\b`, "i").test(terms)
    ? terms.replace(/^(?:BILL|COD|COP)\b\s*/i, "")
      .replace(/^\((?:invoice\/?AR|invoice|cash on delivery|cash on pickup)\)\s*/i, "")
      .replace(/^[-–:;,]\s*/, "").replace(/^\((.*)\)$/, "$1")
    : terms;
  return { paymentMethod, paymentTerms };
}
