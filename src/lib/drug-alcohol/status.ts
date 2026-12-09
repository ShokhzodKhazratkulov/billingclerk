/**
 * Per-driver drug & alcohol status (SAF-7) — PURE and ZERO-SERVER-IMPORT.
 *
 * A DISPLAY, not an enforcement (plan §4 SAF-7; C-52): nothing in the TMS
 * stops a dispatcher assigning a driver this verdict calls "not cleared".
 * The page says so in words. What it computes:
 *   enrolled        — an open pool membership exists
 *   preEmployment   — a negative pre-employment test on record, or the
 *                     DrivertestPreEmployment filing slot current
 *   openViolation   — a Positive/Refusal result with no later ReturnToDuty
 *                     negative (§382.501 removal from safety-sensitive work)
 *   pending         — tests still waiting on a result
 *   clearinghouse   — the ClearinghouseQuery slot's DQ state (the compliance
 *                     catalog owns the annual cadence — read, never re-derived)
 */
import type { DqStateKind } from "@/lib/compliance/dq-status";
import { DA_NEGATIVE_RESULTS, DA_VIOLATION_RESULTS, type DaResult, type DaTestType } from "./vocabulary";

export interface DaStatusTestInput {
  testType: DaTestType;
  result: DaResult;
  orderedOn: string;
  resultOn: string | null;
  voidedAt: string | null;
}
export interface DaStatusInput {
  membership: { enrolledOn: string; consortiumName: string } | null;
  tests: DaStatusTestInput[];
  /** true when the DrugTestPreEmployment filing slot has a current version. */
  preEmploymentFilingOnFile: boolean;
  clearinghouse: DqStateKind | null;
}

export type DaVerdict = "cleared" | "attention" | "not-cleared";
export interface DaDriverStatus {
  enrolled: boolean;
  consortiumName: string | null;
  preEmployment: "on-file" | "pending" | "missing";
  lastRandomOn: string | null;
  lastTestOn: string | null;
  pending: number;
  openViolation: boolean;
  clearinghouse: DqStateKind | null;
  verdict: DaVerdict;
  reasons: string[];
}

const dayOf = (t: DaStatusTestInput) => t.resultOn ?? t.orderedOn;

export function deriveDaStatus(input: DaStatusInput): DaDriverStatus {
  const live = input.tests.filter((t) => t.voidedAt === null).sort((a, b) => (a.orderedOn < b.orderedOn ? -1 : a.orderedOn > b.orderedOn ? 1 : 0));
  const reasons: string[] = [];

  const enrolled = input.membership !== null;
  if (!enrolled) reasons.push("Not enrolled in a random testing pool");

  const preTests = live.filter((t) => t.testType === "PreEmployment");
  const preEmployment: DaDriverStatus["preEmployment"] =
    input.preEmploymentFilingOnFile || preTests.some((t) => DA_NEGATIVE_RESULTS.includes(t.result)) ? "on-file"
    : preTests.some((t) => t.result === "Pending") ? "pending"
    : "missing";
  if (preEmployment === "missing") reasons.push("No negative pre-employment test on record");
  if (preEmployment === "pending") reasons.push("Pre-employment result pending");

  // The LAST violation must be followed by a ReturnToDuty negative to clear.
  let openViolation = false;
  for (const t of live) {
    if (DA_VIOLATION_RESULTS.includes(t.result)) openViolation = true;
    else if (t.testType === "ReturnToDuty" && DA_NEGATIVE_RESULTS.includes(t.result)) openViolation = false;
  }
  if (openViolation) reasons.push("Positive or refused test without a return-to-duty negative");

  const pending = live.filter((t) => t.result === "Pending").length;
  if (pending > 0 && preEmployment !== "pending") reasons.push(`${pending} result${pending === 1 ? "" : "s"} pending`);

  const randoms = live.filter((t) => t.testType === "Random");
  const lastRandomOn = randoms.length ? dayOf(randoms[randoms.length - 1]!) : null;
  const lastTestOn = live.length ? dayOf(live[live.length - 1]!) : null;

  const clearinghouse = input.clearinghouse;
  if (clearinghouse === "expired") reasons.push("Annual Clearinghouse query lapsed");
  else if (clearinghouse === "missingDocument" || clearinghouse === "missingConsent") reasons.push("No Clearinghouse query on file");
  else if (clearinghouse === "expiringSoon") reasons.push("Clearinghouse query due soon");

  const verdict: DaVerdict = openViolation ? "not-cleared" : reasons.length > 0 ? "attention" : "cleared";
  return { enrolled, consortiumName: input.membership?.consortiumName ?? null, preEmployment, lastRandomOn, lastTestOn, pending, openViolation, clearinghouse, verdict, reasons };
}

export const DA_VERDICT_LABELS: Readonly<Record<DaVerdict, string>> = { cleared: "Cleared (display)", attention: "Needs attention", "not-cleared": "Not cleared (display)" };
