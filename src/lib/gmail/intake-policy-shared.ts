/**
 * Client-safe Gmail intake semantics. Keep this module free of database and
 * provider imports so settings UI and server enforcement share one contract.
 */
import type { GmailIntakeMode } from "@/lib/gmail/types";

export const GMAIL_INTAKE_LABEL_LIMIT = 100;
export const GMAIL_PROMOTIONS_LABEL_ID = "CATEGORY_PROMOTIONS";
export const GMAIL_SOCIAL_LABEL_ID = "CATEGORY_SOCIAL";

export interface GmailIntakePolicy {
  mode: GmailIntakeMode;
  labelIds: readonly string[];
}

export function normalizeGmailIntakeLabelIds(
  labelIds: readonly string[]
): string[] {
  return [
    ...new Set(
      labelIds
        .map((labelId) => labelId.trim())
        .filter((labelId) => labelId.length > 0)
    ),
  ].slice(0, GMAIL_INTAKE_LABEL_LIMIT);
}

/**
 * Intake applies only to incoming INBOX messages. Selected labels are ANY-of:
 * AllExcept rejects any match, while OnlySelected requires at least one.
 * An empty OnlySelected policy intentionally pauses all incoming automation.
 */
export function gmailMessageMatchesIntakePolicy(
  messageLabelIds: readonly string[],
  policy: GmailIntakePolicy
): boolean {
  if (!messageLabelIds.includes("INBOX")) return false;
  const selected = new Set(normalizeGmailIntakeLabelIds(policy.labelIds));
  const matchesSelected = messageLabelIds.some((labelId) =>
    selected.has(labelId)
  );
  return policy.mode === "AllExcept" ? !matchesSelected : matchesSelected;
}
