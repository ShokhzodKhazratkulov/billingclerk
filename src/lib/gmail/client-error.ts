/**
 * Structured Gmail transport failures. SERVER-ONLY: these errors expose
 * retry-safety metadata to server routes and ledgers, never to client bundles.
 */
import "server-only";

export type GmailRequestStage =
  | "dispatch"
  | "response"
  | "response_parse";

export interface GmailConnectionErrorContext {
  /**
   * The HTTP status returned by Google, when a response was received. Keep this
   * structured: callers deciding whether an irreversible send is safe to retry
   * must not scrape the human-readable message.
   */
  providerHttpStatus?: number;
  /**
   * `dispatch` means the Gmail request was handed to the HTTP transport but no
   * response arrived. `response` means Google returned a non-success status.
   * `response_parse` means a success response arrived but could not be trusted.
   */
  requestStage?: GmailRequestStage;
  /**
   * GOOGLE'S OWN machine-readable reason, lifted verbatim from the error body
   * (`error.errors[0].reason`, else `error.status`). An HTTP status alone proves
   * only that SOMETHING answered with it — any proxy in front of googleapis.com
   * can synthesise a 429 after Gmail already accepted the message. A caller that
   * wants to treat a status as "Gmail itself refused this outright" must check
   * this field, never the status alone.
   */
  providerReason?: string | null;
  cause?: unknown;
}

export class GmailConnectionError extends Error {
  public readonly providerHttpStatus: number | null;
  public readonly requestStage: GmailRequestStage | null;
  /** Google's own error reason string, when the body carried one. */
  public readonly providerReason: string | null;

  constructor(
    message: string,
    public readonly code:
      | "not_configured"
      | "not_connected"
      | "reauth_required"
      | "google_error",
    context: GmailConnectionErrorContext = {}
  ) {
    super(message);
    this.name = "GmailConnectionError";
    this.providerHttpStatus = context.providerHttpStatus ?? null;
    this.requestStage = context.requestStage ?? null;
    this.providerReason = context.providerReason ?? null;
    if (context.cause !== undefined) this.cause = context.cause;
  }
}
