import type { ParsedDocument } from "@/lib/validation";
import { DocumentIntelligenceUnavailableError } from "@/lib/ai/parse-document";
import { parsedDocumentQuality } from "@/lib/ingestion/parsed-document-normalization";
import { sourceReviewRequired } from "@/lib/ingestion/document-review";
import { PermanentIngestionInputError } from "./ingestion-errors";

const AUTONOMOUS_RETRYABLE_PARSE_FAILURES: ReadonlySet<string> = new Set([
  "unconfigured",
  "timeout",
  "provider_error",
  "invalid_response",
]);

/** Telegram ingestion is autonomous: a provider-unavailable/manual-entry stub
 * is useful to the web upload form, but it must never become a deduped blank
 * load. Only a provider-validated candidate may cross this persistence seam. */
export function assertAutonomousParseCandidate(data: ParsedDocument): void {
  if (sourceReviewRequired(data)) {
    throw new PermanentIngestionInputError("The document has conflicting payment instructions, unreadable carrier rates or a missing vehicle manifest. Review the source in Add Load before creating the load; no load was created.");
  }
  if (data.paymentMethod === "COP") {
    throw new PermanentIngestionInputError("Verify the amount to collect at pickup in Add Load before creating this COP load; no load was created.");
  }
  const quality = parsedDocumentQuality(data);
  if (
    !quality ||
    quality.candidateCount < 1 ||
    quality.score < 1 ||
    quality.issueCodes.includes("EMPTY_EXTRACTION")
  ) {
    const retryableFailures = (
      data.parseProvenance?.failureReasons ?? []
    ).filter((reason) => AUTONOMOUS_RETRYABLE_PARSE_FAILURES.has(reason));
    if (retryableFailures.length > 0) {
      throw new DocumentIntelligenceUnavailableError(retryableFailures);
    }
    throw new PermanentIngestionInputError(
      "Document intelligence found no usable logistics facts; no load was created."
    );
  }
}
