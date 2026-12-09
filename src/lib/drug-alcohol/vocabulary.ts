/**
 * THE drug & alcohol vocabulary (SAF-7, Wave D): test types (§382 subpart C
 * categories), the substance panel, the result vocabulary, and the text
 * limits — declared ONCE here and mirrored by the CHECK constraints in
 * prisma/migrations/20260907150000_drug_alcohol_register (lockstep-asserted
 * by drug-alcohol-lockstep.test.ts, C-24).
 *
 * ZERO-SERVER-IMPORT MODULE: it imports nothing. The register page, the
 * dialogs and the status badges render these labels (C-8).
 *
 * `result` DEFAULTS TO Pending, never Negative (plan §4 SAF-7): a test whose
 * result has not arrived is a pending test, and the only way to mark it
 * negative is a human typing the result date. Membership is explicit per
 * set (C-25); no set is the complement of another.
 */

export const DA_TEST_TYPES = ["PreEmployment", "Random", "PostAccident", "ReasonableSuspicion", "ReturnToDuty", "FollowUp"] as const;
export type DaTestType = (typeof DA_TEST_TYPES)[number];
export const DA_TEST_TYPE_LABELS: Readonly<Record<DaTestType, string>> = {
  PreEmployment: "Pre-employment",
  Random: "Random",
  PostAccident: "Post-accident",
  ReasonableSuspicion: "Reasonable suspicion",
  ReturnToDuty: "Return to duty",
  FollowUp: "Follow-up",
};

export const DA_SUBSTANCES = ["Drug", "Alcohol", "Both"] as const;
export type DaSubstance = (typeof DA_SUBSTANCES)[number];
export const DA_SUBSTANCE_LABELS: Readonly<Record<DaSubstance, string>> = { Drug: "Drug", Alcohol: "Alcohol", Both: "Drug + alcohol" };

/**
 * Results. Positive and Refusal are the two §382.501 violations that remove
 * a driver from safety-sensitive functions until the return-to-duty process
 * completes (status.ts reads DA_VIOLATION_RESULTS explicitly, never "not
 * negative"). NegativeDilute is a negative that a policy may re-collect;
 * Cancelled is neither negative nor positive.
 */
export const DA_RESULTS = ["Pending", "Negative", "NegativeDilute", "Positive", "Refusal", "Cancelled"] as const;
export type DaResult = (typeof DA_RESULTS)[number];
export const DA_RESULT_LABELS: Readonly<Record<DaResult, string>> = {
  Pending: "Pending",
  Negative: "Negative",
  NegativeDilute: "Negative (dilute)",
  Positive: "Positive",
  Refusal: "Refusal to test",
  Cancelled: "Cancelled",
};
export const DA_VIOLATION_RESULTS: readonly DaResult[] = ["Positive", "Refusal"];
export const DA_NEGATIVE_RESULTS: readonly DaResult[] = ["Negative", "NegativeDilute"];

export function isDaTestType(v: unknown): v is DaTestType { return typeof v === "string" && (DA_TEST_TYPES as readonly string[]).includes(v); }
export function isDaSubstance(v: unknown): v is DaSubstance { return typeof v === "string" && (DA_SUBSTANCES as readonly string[]).includes(v); }
export function isDaResult(v: unknown): v is DaResult { return typeof v === "string" && (DA_RESULTS as readonly string[]).includes(v); }

/** Mirrors DrugAlcoholTest_text_check / DrugAlcoholPoolMembership_text_check. */
export const DA_TEXT_LIMITS = {
  ccfNumber: 60,
  collectionSite: 160,
  mroName: 120,
  notes: 2000,
  voidReason: 500,
  consortiumName: 120,
  removalReason: 500,
} as const;

/** Clearinghouse annual limited query cadence (§382.701(b)); the compliance
 *  catalog's ClearinghouseQuery category carries the expiry — this register
 *  only READS that slot (one authority, C-31). */
export const CLEARINGHOUSE_CATEGORY = "ClearinghouseQuery";
export const PRE_EMPLOYMENT_FILING_CATEGORY = "DrugTestPreEmployment";
