import { dayNumberUTC, parseDateDayStrict, toDayStringUTC } from "@/lib/date-utils";
import type { EvidenceDraft } from "@/lib/recon-agent/adapters/types";

/**
 * Evidence dates are context, never settlement authority. A remittance more than
 * thirteen months older than collection, or more than a week in the future, is
 * retained but triaged instead of trusted. The wide past window preserves late
 * and backfilled remittances; this is a review guard, not a deletion policy.
 */
export const EVIDENCE_DATE_MAX_PAST_DAYS = 400;
export const EVIDENCE_DATE_MAX_FUTURE_DAYS = 7;
export const DATE_PLAUSIBILITY_KEY = "datePlausibility";

export type EvidenceDatePlausibility =
  | { status: "plausible"; daysFromReceipt: number }
  | {
      status: "implausible";
      reason: "too_old" | "future";
      daysFromReceipt: number;
      extractedDate: string;
      receiptDate: string;
    };

/** Pure, UTC-day comparison. Null/unparseable values make no date claim. */
export function assessEvidenceDate(
  evidenceDate: string | Date | null | undefined,
  receivedAt: Date
): EvidenceDatePlausibility | null {
  if (evidenceDate == null) return null;
  if (Number.isNaN(receivedAt.getTime())) {
    throw new RangeError("receivedAt must be a valid Date");
  }

  const parsed = evidenceDate instanceof Date ? evidenceDate : parseDateDayStrict(evidenceDate);
  if (!parsed || Number.isNaN(parsed.getTime())) return null;

  const daysFromReceipt = dayNumberUTC(parsed) - dayNumberUTC(receivedAt);
  if (daysFromReceipt < -EVIDENCE_DATE_MAX_PAST_DAYS) {
    return {
      status: "implausible",
      reason: "too_old",
      daysFromReceipt,
      extractedDate: toDayStringUTC(parsed),
      receiptDate: toDayStringUTC(receivedAt),
    };
  }
  if (daysFromReceipt > EVIDENCE_DATE_MAX_FUTURE_DAYS) {
    return {
      status: "implausible",
      reason: "future",
      daysFromReceipt,
      extractedDate: toDayStringUTC(parsed),
      receiptDate: toDayStringUTC(receivedAt),
    };
  }
  return { status: "plausible", daysFromReceipt };
}

/** Stamp only suspect dates. The extracted value remains preserved on the row. */
export function applyDatePlausibility(
  drafts: EvidenceDraft[],
  receivedAt: Date
): EvidenceDraft[] {
  return drafts.map((draft) => {
    const verdict = assessEvidenceDate(draft.evidenceDate, receivedAt);
    if (!verdict || verdict.status === "plausible") return draft;
    return {
      ...draft,
      rawExtract: {
        ...draft.rawExtract,
        [DATE_PLAUSIBILITY_KEY]: verdict,
      },
    };
  });
}

/** Explicit-status reader for newly stamped rows; legacy rows are derived live. */
export function rawExtractHasImplausibleDate(rawExtract: unknown): boolean {
  if (rawExtract == null || typeof rawExtract !== "object" || Array.isArray(rawExtract)) {
    return false;
  }
  const verdict = (rawExtract as Record<string, unknown>)[DATE_PLAUSIBILITY_KEY];
  if (verdict == null || typeof verdict !== "object" || Array.isArray(verdict)) {
    return false;
  }
  return (verdict as { status?: unknown }).status === "implausible";
}
