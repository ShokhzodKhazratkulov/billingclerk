export type GmailPushRetryableErrorCode =
  | "invalid_history_id"
  | "malformed_history"
  | "history_window_progressed"
  | "classification_limit"
  | "classification_pending"
  | "deadline_reached"
  | "classification_failed"
  | "cursor_conflict"
  | "stale_history_recovery_incomplete";

export class GmailPushRetryableError extends Error {
  constructor(
    message: string,
    public readonly code: GmailPushRetryableErrorCode
  ) {
    super(message);
    this.name = "GmailPushRetryableError";
  }
}
