/** Pure attachment bounds shared by every reconciliation document reader. */
export const MAX_RECON_ATTACHMENT_BYTES = 8 * 1024 * 1024;
/** Eight worst-case 30s calls leave one minute of a 300s invocation for Gmail,
 * storage, DB receipts, and cleanup. */
export const RECON_DOCUMENT_ATTACHMENTS_PER_RUN = 8;
/** One email can contain many signature/banner scans. Read at most two in one
 * concurrent batch; every deferred candidate receives the same review receipt. */
export const RECON_DOCUMENT_ATTACHMENTS_PER_MESSAGE = 2;

/** Reserve no more than three minutes of a five-minute invocation for external
 * AI waits. The remaining two minutes cover Gmail fetches, storage, tenant DB
 * receipts, cleanup, and platform scheduling variance. */
export const RECON_AI_TIME_BUDGET_MS = 180_000;
export const RECON_DOCUMENT_BATCH_RESERVATION_MS = 30_000;
export const RECON_TEXT_FALLBACK_RESERVATION_MS = 20_000;

export interface ReconAiTimeBudget {
  remainingMs: number;
}

/** Synchronously reserve worst-case provider time before a call begins. Gmail
 * processing is sequential outside each two-document batch, so this makes the
 * total deadline arithmetic deterministic even when the upstream stalls. */
export function reserveReconAiTime(
  budget: ReconAiTimeBudget,
  reservationMs: number
): boolean {
  if (!Number.isFinite(reservationMs) || reservationMs <= 0) return false;
  if (budget.remainingMs < reservationMs) return false;
  budget.remainingMs -= reservationMs;
  return true;
}

const DOCUMENT_MIMES = new Set(["application/pdf", "image/png", "image/jpeg", "image/jpg"]);

export function isReconDocumentMime(mime: string | null | undefined): boolean {
  return typeof mime === "string" && DOCUMENT_MIMES.has(mime.trim().toLowerCase());
}
