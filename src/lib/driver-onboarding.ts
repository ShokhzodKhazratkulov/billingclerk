/**
 * Driver onboarding wizard — the PURE half (Wave D). ZERO-SERVER-IMPORT: the
 * step list, the DQ-file commit order and the per-row validators that turn
 * what the office typed into the exact bodies the EXISTING routes accept
 * (POST /api/drivers, POST /api/trips/compensation-policies,
 * POST /api/recurring-deductions, POST /api/compliance/documents). The wizard
 * adds no server transition of its own: every step commits through the
 * route that already owns that write, so nothing here can bypass a gate
 * (C-2/C-31). Money crosses to integer cents exactly once, here, through
 * money.ts (C-5).
 */
import { categoriesForSubject, type ComplianceCategorySpec } from "@/lib/compliance/catalog";
import { DEDUCTION_CATEGORIES, type DeductionCategory } from "@/lib/deduction-categories";
import { parseDateDayStrict } from "@/lib/date-utils";
import { MoneyError, toCentsStrict, type Cents } from "@/lib/money";

export const ONBOARDING_STEPS = [
  { key: "driver", title: "Driver" },
  { key: "pay", title: "Trip pay" },
  { key: "deductions", title: "Deductions" },
  { key: "dq", title: "DQ file" },
  { key: "done", title: "Done" },
] as const;
export type OnboardingStepKey = (typeof ONBOARDING_STEPS)[number]["key"];

// ─── DQ file ────────────────────────────────────────────────────────────────

/**
 * The Driver catalog in COMMIT order: agreements first, then filings, then
 * documents. A consent agreement must be current before the document it
 * authorizes (MVR, Clearinghouse query, PSP) is created — compliance/write.ts
 * STEP 3 refuses `missing-consent` otherwise — so the wizard never has to
 * explain a refusal the order alone prevents.
 */
const CLASS_ORDER = { Agreement: 0, Filing: 1, Document: 2 } as const;
export function dqOnboardingSpecs(): readonly ComplianceCategorySpec[] {
  return [...categoriesForSubject("Driver")].sort((a, b) => CLASS_ORDER[a.docClass] - CLASS_ORDER[b.docClass]);
}

export interface DqRowDraft {
  include: boolean;
  issuedOn: string;
  expiresOn: string;
  signedOn: string;
  documentNumber: string;
}
export const EMPTY_DQ_ROW: DqRowDraft = { include: false, issuedOn: "", expiresOn: "", signedOn: "", documentNumber: "" };

export interface DqRowFields {
  issuedOn: string | null;
  expiresOn: string | null;
  signedOn: string | null;
  documentNumber: string | null;
}
export type DqRowInput = { ok: true; category: string; fields: DqRowFields } | { ok: false; message: string };

function day(value: string, label: string): { ok: true; value: string | null } | { ok: false; message: string } {
  const t = value.trim();
  if (t === "") return { ok: true, value: null };
  return parseDateDayStrict(t) ? { ok: true, value: t } : { ok: false, message: `${label} must be a real date (YYYY-MM-DD).` };
}

/** One row → the metadata-only version body, or the reason it cannot be sent.
 *  Mirrors what the route and the DB CHECKs require by class: a Document
 *  EXPIRES (expiresOn required), an Agreement is SIGNED (signedOn required),
 *  a Filing carries what it has. */
export function dqRowInput(spec: ComplianceCategorySpec, draft: DqRowDraft): DqRowInput {
  const issued = day(draft.issuedOn, "Issued on");
  if (!issued.ok) return issued;
  const expires = day(draft.expiresOn, "Expires on");
  if (!expires.ok) return expires;
  const signed = day(draft.signedOn, "Signed on");
  if (!signed.ok) return signed;
  if (spec.docClass === "Document" && expires.value === null) return { ok: false, message: `${spec.label} needs an expiry date.` };
  if (spec.docClass === "Agreement" && signed.value === null) return { ok: false, message: `${spec.label} needs the date it was signed.` };
  if (issued.value && expires.value && expires.value < issued.value) return { ok: false, message: `${spec.label} cannot expire before it was issued.` };
  const documentNumber = draft.documentNumber.trim();
  if (documentNumber.length > 120) return { ok: false, message: "Document number is limited to 120 characters." };
  return {
    ok: true,
    category: spec.category,
    fields: { issuedOn: issued.value, expiresOn: expires.value, signedOn: signed.value, documentNumber: documentNumber === "" ? null : documentNumber },
  };
}

// ─── Recurring deductions ───────────────────────────────────────────────────

export interface DeductionDraft { description: string; category: string; flat: string; perMile: string }
export const EMPTY_DEDUCTION_DRAFT: DeductionDraft = { description: "", category: "", flat: "", perMile: "" };
export type DeductionInput =
  | { ok: true; input: { description: string; category: DeductionCategory | null; flatCents: Cents; perMileCents: Cents } }
  | { ok: false; message: string };

function cents(raw: string, label: string): { ok: true; value: Cents } | { ok: false; message: string } {
  // Blank means "no such component" (0). Anything typed must read end to end —
  // toCentsStrict refuses "12abc" and a present "0" alike, so the deduction
  // can never be booked at $0 by a typo.
  if (raw.trim() === "") return { ok: true, value: 0 };
  try {
    const value = toCentsStrict(raw);
    if (value < 0) return { ok: false, message: `${label} cannot be negative.` };
    return { ok: true, value };
  } catch (e) {
    return { ok: false, message: e instanceof MoneyError ? `${label} must be a dollar amount, e.g. 125.00.` : String(e) };
  }
}

/** Dollars typed → integer cents once; garbage refused, never coerced to 0 (C-5). */
export function deductionInput(draft: DeductionDraft): DeductionInput {
  const description = draft.description.trim();
  if (description === "") return { ok: false, message: "Describe the deduction (e.g. Occupational accident insurance)." };
  if (description.length > 300) return { ok: false, message: "Description is limited to 300 characters." };
  const flat = cents(draft.flat, "Flat amount");
  if (!flat.ok) return flat;
  const perMile = cents(draft.perMile, "Per-mile rate");
  if (!perMile.ok) return perMile;
  if (flat.value === 0 && perMile.value === 0) return { ok: false, message: "Enter a flat amount or a per-mile rate." };
  const category = (DEDUCTION_CATEGORIES as readonly string[]).includes(draft.category) ? (draft.category as DeductionCategory) : null;
  return { ok: true, input: { description, category, flatCents: flat.value, perMileCents: perMile.value } };
}

// ─── Summary ────────────────────────────────────────────────────────────────

export interface OnboardingOutcome {
  driverName: string;
  policySaved: boolean;
  deductions: number;
  documents: number;
  documentFailures: number;
}
export function onboardingSummaryLines(o: OnboardingOutcome): string[] {
  const lines = [`${o.driverName} is on the roster.`];
  lines.push(o.policySaved ? "A Trip pay policy is in force." : "No Trip pay policy yet — trip pay stays manual until one is saved in Settings → Trip operations.");
  lines.push(o.deductions === 0 ? "No recurring deductions." : `${o.deductions} recurring deduction${o.deductions === 1 ? "" : "s"} will apply on every settlement.`);
  lines.push(o.documents === 0 ? "No DQ documents recorded yet — the profile's Documents tab shows what is missing." : `${o.documents} DQ document${o.documents === 1 ? "" : "s"} recorded.`);
  if (o.documentFailures > 0) lines.push(`${o.documentFailures} document${o.documentFailures === 1 ? " was" : "s were"} refused — see the DQ step or the profile.`);
  return lines;
}
