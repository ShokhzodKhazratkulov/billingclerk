/**
 * Surface, cursor-prefix, and tenant-key policy for durable storage intents.
 *
 * Keeping this policy separate makes every recovery surface explicit without
 * coupling cursor serialization or reconciliation flow to key construction.
 */
import "server-only";

import { createHash } from "node:crypto";
import { isRoadsideReportKey } from "@/lib/roadside/report-file";
import { isOrgNamespacedKey } from "@/lib/storage";

export const STORAGE_WRITE_INTENT_PREFIX = "document-upload:";
/** A separate expand-compatible namespace: the previous production reader
 * scans only STORAGE_WRITE_INTENT_PREFIX, so it ignores roadside intents
 * instead of quarantining a payload shape it does not understand. */
export const ROADSIDE_REPORT_WRITE_INTENT_PREFIX =
  "roadside-report-upload:";
/** Claims repair invoices are receipted by ClaimDamageLink, not Document.
 * Keep their recovery authority in a distinct prefix so every deployed
 * reconciler either understands the receipt table or ignores the row. */
export const CLAIM_REPAIR_INVOICE_WRITE_INTENT_PREFIX =
  "claim-repair-invoice-upload:";
/** Accident reports are receipted by ComplianceDocVersion, not Document. */
export const ACCIDENT_POLICE_REPORT_WRITE_INTENT_PREFIX =
  "accident-police-report-upload:";
/** Factor NOA stamps are receipted by Factor.noaStampFileKey. */
export const FACTOR_NOA_STAMP_WRITE_INTENT_PREFIX =
  "factor-noa-stamp-upload:";
export const STORAGE_WRITE_INTENT_QUARANTINE_PREFIX =
  "document-upload-invalid:";

export type StorageWriteIntentSurface =
  | "document"
  | "roadside-report"
  | "claim-repair-invoice"
  | "accident-police-report"
  | "factor-noa-stamp";

/** Accident police-report versions are retained; replacement never schedules
 * deletion of the prior version's object. */
export type StorageCleanupIntentSurface = Exclude<
  StorageWriteIntentSurface,
  "document" | "accident-police-report"
>;

export function storageWriteIntentCursorKey(
  objectKey: string,
  surface: StorageWriteIntentSurface = "document"
): string {
  const digest = createHash("sha256").update(objectKey).digest("hex");
  const prefix =
    surface === "document"
      ? STORAGE_WRITE_INTENT_PREFIX
      : surface === "roadside-report"
        ? ROADSIDE_REPORT_WRITE_INTENT_PREFIX
      : surface === "claim-repair-invoice"
          ? CLAIM_REPAIR_INVOICE_WRITE_INTENT_PREFIX
          : surface === "accident-police-report"
            ? ACCIDENT_POLICE_REPORT_WRITE_INTENT_PREFIX
            : FACTOR_NOA_STAMP_WRITE_INTENT_PREFIX;
  return `${prefix}${digest}`;
}

export function storageWriteIntentSurfaceFromCursorKey(
  cursorKey: string
): StorageWriteIntentSurface | null {
  if (cursorKey.startsWith(STORAGE_WRITE_INTENT_PREFIX)) return "document";
  if (cursorKey.startsWith(ROADSIDE_REPORT_WRITE_INTENT_PREFIX)) {
    return "roadside-report";
  }
  if (cursorKey.startsWith(CLAIM_REPAIR_INVOICE_WRITE_INTENT_PREFIX)) {
    return "claim-repair-invoice";
  }
  if (cursorKey.startsWith(ACCIDENT_POLICE_REPORT_WRITE_INTENT_PREFIX)) {
    return "accident-police-report";
  }
  if (cursorKey.startsWith(FACTOR_NOA_STAMP_WRITE_INTENT_PREFIX)) {
    return "factor-noa-stamp";
  }
  return null;
}

/** d718ab14 wrote roadside v1 payloads under the generic Document prefix.
 * During a rolling deploy the key itself supplies the legacy receipt surface. */
export function storageWriteIntentReceiptSurface(
  intent: {
    version: 1 | 2;
    surface: StorageWriteIntentSurface;
    key: string;
  },
  cursorSurface: StorageWriteIntentSurface,
  orgId: string
): StorageWriteIntentSurface {
  return intent.version === 1 &&
    cursorSurface === "document" &&
    isRoadsideReportKey(intent.key, orgId)
    ? "roadside-report"
    : intent.surface;
}

export function isStorageWriteIntentKeyValid(
  key: string,
  surface: StorageWriteIntentSurface,
  orgId: string
): boolean {
  if (surface === "document") return isOrgNamespacedKey(key, orgId);
  if (surface === "roadside-report") return isRoadsideReportKey(key, orgId);
  if (surface === "claim-repair-invoice") {
    return isOrgNamespacedKey(key, orgId, "claims");
  }
  if (surface === "accident-police-report") {
    return isOrgNamespacedKey(key, orgId, "compliance-docs");
  }
  return isOrgNamespacedKey(key, orgId, "factors");
}
