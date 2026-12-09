import { formatDateUTC } from "@/lib/date-utils";
import { csvEscape } from "@/lib/table-export";
import type { ExpiringDocumentRow } from "@/lib/compliance-shared";
import { complianceLabel } from "@/lib/compliance/catalog";
import type { InspectionIndexRow } from "@/lib/inspection-index-shared";
import type { InspectionStatus } from "@/lib/inspection-shared";
import { RequestJsonError } from "@/lib/hooks/request-json";

export const DRIVER_DOCUMENTS_ANCHOR_ID = "driver-documents";

/**
 * Turn a compliance-write failure into operator-facing copy. write.ts's
 * refusal codes (src/lib/compliance/write.ts), not guessed strings.
 *
 * MUST read the STRUCTURED error, never re-parse `.message` as JSON —
 * `.message` was already reduced to the bare `body.error` string by
 * request-json.ts, so `JSON.parse(error.message)` unconditionally threw and
 * every refusal below silently fell back to the raw code instead of its
 * sentence (docs/DEFECT_LOG.md C-27, D-2026-0829-1).
 *
 * The refusal CODE itself lives in `.message` (request-json.ts's `.code`
 * reads a `body.code` field the compliance routes never send — they put the
 * code under `body.error`, which `.message` already is; measured live
 * against `/api/compliance/documents`'s actual 422 body,
 * `{"error":"missing-consent","requires":"MvrConsent"}`, `.code` comes back
 * `null` for every compliance refusal). The rest of the refusal detail
 * (`requires`, etc.) lives in `.detail`, the full parsed body.
 *
 * A non-`RequestJsonError` (e.g. the network-error/session-expiry Errors
 * request-json.ts itself throws) falls back to its own `.message`, which is
 * already a real sentence. An UNMAPPED code intentionally surfaces AS THE
 * RAW CODE — better than a generic "couldn't save" for a refusal this
 * function doesn't yet know how to phrase.
 */
export function complianceRefusalMessage(error: unknown): string {
  if (!(error instanceof RequestJsonError)) {
    return error instanceof Error ? error.message : "Couldn't save. Please try again.";
  }
  const code = error.message;
  const detail = error.detail;
  if (code === "missing-consent") {
    const requires = typeof detail?.requires === "string" ? detail.requires : "consent";
    return `A signed ${requires} is required before this can be recorded.`;
  }
  if (code === "expiry-required") return "An expiration date is required for this document.";
  if (code === "signature-required") return "A signed date is required for this agreement.";
  if (code === "slot-conflict") return "This category is already being updated — try again.";
  if (code === "slot-archived") return "This category was archived — reopen it before adding a version.";
  if (code === "category-active") return "This category already has an active slot — refresh and try again.";
  return code || "Couldn't save. Please try again.";
}

export function driverDocumentsHref(driverId: string): string {
  return `/drivers?driver=${encodeURIComponent(driverId)}#${DRIVER_DOCUMENTS_ANCHOR_ID}`;
}

export function complianceExportUrl(driverId: string): string {
  return `/api/compliance/export?driverId=${encodeURIComponent(driverId)}`;
}

/** Client visibility mirror only; the export route remains authoritative. */
export function canExportDotPackage(role: string | undefined): boolean {
  return role === "owner" || role === "admin" || role === "accountant";
}

export function inspectionStatusLabel(status: InspectionStatus): string {
  return status === "PickupSigned" ? "Pickup signed" : status;
}

export function inspectionStatusVariant(
  status: InspectionStatus
): "neutral" | "info" | "success" | "error" {
  if (status === "Completed") return "success";
  if (status === "PickupSigned") return "info";
  if (status === "Voided") return "error";
  return "neutral";
}

export function inspectionPhotoLabel(row: InspectionIndexRow): string {
  return `${row.photoCounts.total} (${row.photoCounts.Pickup} pickup / ${row.photoCounts.Delivery} delivery)`;
}

function csvLine(values: Array<string | number>): string {
  return values.map((value) => csvEscape(String(value))).join(",");
}

export function expiringDocumentsCsv(rows: ExpiringDocumentRow[]): string {
  const header = csvLine([
    "Subject",
    "Subject type",
    "Category",
    "Class",
    "Expiration date",
    "Days left",
    // C4/L4-F3: an auditor handed this export could not previously see WHY a
    // row is due — the wire already carries leadDays/due (compliance-shared.ts),
    // it was simply unexported.
    "Alert lead days",
    "Due",
    "File attached",
  ]);
  return [
    header,
    ...rows.map((row) =>
      csvLine([
        row.subjectName,
        row.subjectType,
        complianceLabel(row.subjectType, row.category) ?? row.category,
        row.docClass,
        row.expirationDate,
        row.daysLeft,
        row.leadDays,
        row.due ? "Yes" : "No",
        row.hasFile ? "Yes" : "No",
      ])
    ),
  ].join("\n");
}

export function inspectionsCsv(rows: InspectionIndexRow[]): string {
  const header = csvLine([
    "Load number",
    "Origin",
    "Destination",
    "Driver",
    "Status",
    "Damage count",
    "Pickup photos",
    "Delivery photos",
    "Created date",
  ]);
  return [
    header,
    ...rows.map((row) =>
      csvLine([
        row.load.loadNumber ?? "",
        row.load.origin,
        row.load.destination,
        row.driver?.name ?? "Unassigned",
        inspectionStatusLabel(row.status),
        row.damageCount,
        row.photoCounts.Pickup,
        row.photoCounts.Delivery,
        formatDateUTC(row.createdAt),
      ])
    ),
  ].join("\n");
}
