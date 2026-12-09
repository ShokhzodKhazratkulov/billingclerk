/**
 * Roadside refusal codes (src/lib/roadside/write.ts ROADSIDE_REFUSAL_STATUS)
 * → operator-facing copy. Reads the STRUCTURED error (RequestJsonError's
 * `.message` is already the bare `body.error` code, `.detail` the full body)
 * — never re-parses `.message` as JSON (docs/DEFECT_LOG.md C-27,
 * D-2026-0829-1, the compliance-ui.ts lesson). An UNMAPPED code surfaces AS
 * THE RAW CODE, never a generic sentence.
 *
 * ZERO-SERVER-IMPORT: request-json.ts is a pure fetch wrapper.
 */
import { RequestJsonError } from "@/lib/hooks/request-json";
import { MAX_ROADSIDE_VIOLATIONS } from "./vocabulary";

const SENTENCES: Readonly<Record<string, string>> = {
  "not-found": "That inspection could not be found.",
  "driver-not-found": "That driver could not be found in this organization.",
  "co-driver-not-found": "That co-driver could not be found in this organization.",
  "truck-not-found": "That power unit could not be found (or is archived).",
  "trailer-not-found": "That trailer could not be found (or is archived).",
  "trip-not-found": "That trip could not be found.",
  "load-not-found": "That load could not be found.",
  "driver-required": "A driver is required unless the inspection is Level 5 (vehicle-only).",
  "co-driver-equals-driver": "The co-driver must be different from the driver.",
  "report-number-active": "An active inspection already carries this report number.",
  "report-number-conflict": "An active inspection already carries this report number — try again.",
  "violations-frozen": "Violations are frozen once the correction is certified. Reopen the inspection to edit them.",
  "header-frozen": "The report header is frozen once the correction is certified. Reopen the inspection to edit it.",
  "illegal-transition": "That change is not allowed from the inspection's current status.",
  "nothing-to-certify": "There are no violations to certify — close a clean report instead.",
  "uncorrected-violations": "Every violation must be marked corrected before the correction can be certified.",
  "close-needs-certification": "Certify the correction before closing an inspection that carries violations.",
  "archived": "This inspection is archived.",
  "not-archived": "This inspection is not archived.",
  "subject-gone": "That driver, unit, trip or load no longer exists.",
  "fine-total-overflow": "The fine total would exceed the maximum this register can store.",
  "violation-limit-reached": `This report already has the maximum of ${MAX_ROADSIDE_VIOLATIONS} violations.`,
  "correction-date-required": "A correction note needs a correction date.",
  "stamp-invariant": "The database refused this change — reload and try again.",
  "filename-too-long": "The file name is too long (300 characters max) — rename the file and try again.",
};

export function roadsideRefusalMessage(error: unknown): string {
  if (!(error instanceof RequestJsonError)) {
    return error instanceof Error ? error.message : "Couldn't save. Please try again.";
  }
  const code = error.message;
  if (code === "Invalid input") {
    const issues = error.detail?.issues;
    const first = Array.isArray(issues) ? (issues[0] as { message?: string; path?: unknown[] } | undefined) : undefined;
    return first?.message ? `${Array.isArray(first.path) && first.path.length ? `${first.path.join(".")}: ` : ""}${first.message}` : "Invalid input.";
  }
  return SENTENCES[code] ?? (code || "Couldn't save. Please try again.");
}
