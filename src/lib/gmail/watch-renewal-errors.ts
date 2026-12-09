import "server-only";
import { GmailPushRetryableError } from "@/lib/gmail/push";
import { GmailReconBridgeRetryableError } from "@/lib/gmail/recon-bridge";

const DEFERRED_PUSH_CODES = new Set<GmailPushRetryableError["code"]>([
  "history_window_progressed",
  "classification_limit",
  "classification_pending",
  "deadline_reached",
  "cursor_conflict",
  "stale_history_recovery_incomplete",
]);

const DEFERRED_RECON_CODES = new Set<GmailReconBridgeRetryableError["code"]>([
  "processing_pending",
  "delivery_limit",
  "deadline_reached",
]);

export function classifyGmailCatchUpError(error: unknown): {
  deferred: boolean;
  code: string;
} {
  const deferred =
    (error instanceof GmailPushRetryableError &&
      DEFERRED_PUSH_CODES.has(error.code)) ||
    (error instanceof GmailReconBridgeRetryableError &&
      DEFERRED_RECON_CODES.has(error.code));
  const code =
    error instanceof GmailPushRetryableError ||
    error instanceof GmailReconBridgeRetryableError
      ? error.code
      : error instanceof Error
        ? error.name
        : "unknown_error";
  return { deferred, code };
}
