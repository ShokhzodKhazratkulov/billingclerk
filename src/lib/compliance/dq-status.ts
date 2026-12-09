/**
 * Pure DQ (driver-qualification) status derivation for one subject's compliance
 * slots. Client-safe: imports only catalog.ts + date-utils.ts, so the slots
 * table and the nav badge can compute a badge without dragging Prisma into the
 * browser bundle (C-8).
 *
 * This is a MIRROR, never the enforcement. The server refusal (write.ts STEP 3,
 * the consent gate) is what actually stops an unauthorized MVR pull; this module
 * only computes what a badge should say about rows the server already returned.
 * If the two ever disagree, the route wins (§5.2).
 */
import type { ComplianceCategorySpec, ComplianceDocClass } from "./catalog";
import { daysUntilDue, toDayStringUTC } from "@/lib/date-utils";

export type DqStateKind =
  | "missingConsent"
  | "missingDocument"
  | "expired"
  | "expiringSoon"
  | "current";

/** Duck-typed against ComplianceVersionRow (doc-current.ts) and the wire shape
 *  the API returns — this module never imports the server type. */
export interface DqVersionLike {
  expiresOn: string | Date | null;
  signedOn: string | Date | null;
}

export interface DqCategoryState {
  category: string;
  docClass: ComplianceDocClass;
  state: DqStateKind;
  /** Day-string, only when the current version carries an expiry. */
  expiresOn: string | null;
  daysLeft: number | null;
}

/**
 * One category's state, given its catalog spec, its own current version (or
 * null when the slot has never had one), and — ONLY when `spec.requiresConsent`
 * is set — the consent category's current version. Pure; never decides whether
 * a write is allowed (C-2 — write.ts STEP 3 is the enforcement).
 */
export function dqCategoryState(
  spec: ComplianceCategorySpec,
  currentVersion: DqVersionLike | null,
  consentVersion: DqVersionLike | null,
  now: Date = new Date(),
  /** L4-F1/L2-F2/L5-F3: the RESOLVED per-org lead-days threshold (from
   *  settings-contract.ts's resolveLeadDays), never re-read from the
   *  catalog inside this function. Defaults to `spec.leadDays` ONLY for a
   *  caller with genuinely no settings context (there is none left in
   *  product code after this round — every caller resolves through
   *  useComplianceSettings/readComplianceSettingsTx first). Without this
   *  parameter, an org-saved override changes the Expiring tab/nav badge
   *  but not this same document's own row here — two answers for one
   *  document (panel L4-F1/L2-F2/L5-F3). */
  leadDays: number = spec.leadDays
): DqCategoryState {
  const base = { category: spec.category, docClass: spec.docClass };

  if (spec.requiresConsent && !consentVersion?.signedOn) {
    return { ...base, state: "missingConsent", expiresOn: null, daysLeft: null };
  }
  if (!currentVersion) {
    return { ...base, state: "missingDocument", expiresOn: null, daysLeft: null };
  }
  // An Agreement with a current version but no signature mirrors write.ts's
  // STEP 1 refusal (signature-required, L4-F2): the badge must not say
  // "Current" for a row the server would refuse to build on.
  if (spec.docClass === "Agreement" && !currentVersion.signedOn) {
    return { ...base, state: "missingDocument", expiresOn: null, daysLeft: null };
  }

  const daysLeft = daysUntilDue(currentVersion.expiresOn, now);
  if (daysLeft === null) {
    // No expiresOn on file: legal for an Agreement (ComplianceDocVersion_
    // agreement_signed_check requires signedOn, never expiresOn) and legal
    // for a Filing (neither date CHECK applies) — having a current version
    // at all is the whole state for either. A Document always carries an
    // expiresOn (expiry_required_check), so this branch is an Agreement or
    // an UNDATED Filing, never a Document.
    return { ...base, state: "current", expiresOn: null, daysLeft: null };
  }
  const expiresOn = toDayStringUTC(new Date(currentVersion.expiresOn as string | Date));
  if (daysLeft < 0) return { ...base, state: "expired", expiresOn, daysLeft };
  if (daysLeft <= leadDays) return { ...base, state: "expiringSoon", expiresOn, daysLeft };
  return { ...base, state: "current", expiresOn, daysLeft };
}
