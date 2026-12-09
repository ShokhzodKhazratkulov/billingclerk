// Relative, not the `@/lib` alias: this module is imported by the native app
// through `@billingclerk/shared/cod-outcome`, where `@/*` resolves to the
// MOBILE source tree (apps/mobile/src) and would not find money.ts. `money.ts`
// and `date-utils.ts` are shareable for the same reason — they reach for no
// aliased imports. Keep it that way.
import { formatUSD, toCents } from "./money";

/**
 * Structured COD review outcomes for the Draft proposal editor.
 *
 * The owner smoke-test of the COD review flow produced audit reasons like
 * "adsad" — a REQUIRED free-text field with nothing to say always degenerates
 * into garbage, which is worse than no reason because it looks reviewed.
 * These outcomes replace typing with a choice; the stored overrideReason is
 * generated from the choice, so the audit trail stays human-readable and
 * greppable ("COD not collected from driver") without asking the owner to
 * compose a sentence. Free text survives as an OPTIONAL detail suffix and is
 * required only for "other", where the choice alone carries no information.
 *
 * The "full"/"none"/"partial" strings deliberately match the ones the finalize
 * CodReconcileDialog stamps, so audit queries see ONE vocabulary regardless of
 * which surface recorded the cash.
 */
export const COD_OUTCOMES = [
  { value: "full", label: "Collected in full from driver" },
  { value: "none", label: "Not collected" },
  { value: "partial", label: "Partially collected" },
  { value: "office", label: "Collected by office" },
  { value: "other", label: "Other reason…" },
] as const;

export type CodOutcome = (typeof COD_OUTCOMES)[number]["value"];

export function isCodOutcome(value: string): value is CodOutcome {
  return COD_OUTCOMES.some((outcome) => outcome.value === value);
}

/** Stamped when the owner accepts the policy-proposed amount unchanged. The
 *  click itself is the acknowledgement; the server records who and when. */
export const CONFIRMED_AS_PROPOSED = "Confirmed as proposed";

/**
 * Build the overrideReason string for a structured COD decision.
 *
 * Returns null when the decision is unusable — currently only "other" with no
 * detail, since a bare "Other" in the audit trail says nothing. Callers treat
 * null as a validation failure, not a stampable reason.
 */
export function codOutcomeReason(
  outcome: CodOutcome,
  amountCents: number,
  detail: string
): string | null {
  const suffix = detail.trim() ? ` — ${detail.trim()}` : "";
  switch (outcome) {
    case "full":
      return `COD collected in full from driver${suffix}`;
    case "none":
      return `COD not collected from driver${suffix}`;
    case "partial":
      return `COD partially collected — ${formatUSD(amountCents)}${suffix}`;
    case "office":
      return `COD collected by office${suffix}`;
    case "other":
      // The server requires >=3 chars; anything shorter is as empty as "adsad".
      return detail.trim().length >= 3 ? detail.trim() : null;
  }
}

/**
 * Recover the structured outcome (and optional detail suffix) from a stored
 * overrideReason, for re-editing an already-confirmed line. Without this, the
 * Edit form would reset the outcome select to "full" regardless of what was
 * stamped — and an owner reopening a "Not collected" line just to tweak the
 * detail would silently re-stamp it as collected-in-full.
 *
 * CONFIRMED_AS_PROPOSED and unrecognized legacy strings both need a sane
 * fallback: the stamp maps to a fresh default ("full", no detail) since the
 * owner is now recording what actually happened; anything else preserves the
 * original text as an "other" reason so no audit information is lost.
 */
export function inferCodOutcome(reason: string): { outcome: CodOutcome; detail: string } {
  if (reason === CONFIRMED_AS_PROPOSED) return { outcome: "full", detail: "" };
  const prefixes: Array<[CodOutcome, string]> = [
    ["full", "COD collected in full from driver"],
    ["none", "COD not collected from driver"],
    ["office", "COD collected by office"],
  ];
  for (const [outcome, prefix] of prefixes) {
    if (reason.startsWith(prefix)) {
      const rest = reason.slice(prefix.length);
      return { outcome, detail: rest.startsWith(" — ") ? rest.slice(3) : "" };
    }
  }
  if (reason.startsWith("COD partially collected")) {
    // Shape: "COD partially collected — $X.XX[ — detail]" (this dialog) or
    // "… — $X.XX of $Y.YY" (finalize dialog). The amount segment is dropped —
    // the form's amount field is seeded from line.amountCents, not the string.
    const parts = reason.split(" — ");
    return { outcome: "partial", detail: parts.slice(2).join(" — ") };
  }
  return { outcome: "other", detail: reason };
}

/**
 * Parse a dollars input for the COD applied amount, returning NaN for garbage.
 *
 * Unlike the reconcile dialog's toCentsStrict wrapper, $0 is a VALID applied
 * amount here (policy "off" proposes exactly $0), so this validates the full
 * string shape itself and only then converts via toCents. An empty or
 * non-numeric entry must surface as NaN — never silently become 0, which
 * would wipe a real deduction (C-5 money-boundary).
 */
export function parseAppliedCents(value: string): number {
  const stripped = value.replace(/[$,\s]/g, "");
  if (!/^(\d+(\.\d+)?|\.\d+)$/.test(stripped)) return Number.NaN;
  return toCents(stripped);
}
