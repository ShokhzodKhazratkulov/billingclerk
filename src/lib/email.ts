/**
 * Resend email helper. Best-effort: returns { ok: false, messageId: null } (never
 * throws) on failure or when RESEND_API_KEY is unset, so a mail outage can't break
 * a caller (e.g. the AR billing cron). Failures are captured (Sentry + structured
 * log) — a broker dunning email that silently doesn't send looks identical to
 * "broker ignoring us" unless the failure is visible somewhere.
 *
 * Returns a { ok, messageId } RESULT (not a bare boolean): `ok` is the send
 * success (the old contract — callers that only care read `.ok`), and `messageId`
 * is Resend's outbound message id, the threading anchor the Dunning Reply Agent
 * stores on a DunningEvent so an inbound broker reply (In-Reply-To that id) can be
 * matched back to the touch that provoked it.
 *
 * The optional 4th arg carries an HTML alternative and/or file attachments (e.g.
 * an invoice/statement PDF from src/lib/pdf). Attachments go to Resend as base64
 * `content`. The sender is RESEND_FROM (env) so a verified-domain address can
 * replace the onboarding sandbox once DNS is set up, without a code change.
 */
import { captureError } from "@/lib/observe";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { plainEmailHtml } from "@/lib/email-content";

/** A file to attach; `content` is the raw bytes (base64-encoded before send). */
export interface EmailAttachment {
  filename: string;
  content: Buffer;
}

export interface SendEmailOptions {
  /** Server-derived company identity for the production Resend suppression list. */
  orgId?: string;
  /** HTML body — sent alongside the plain-text `body` as the rich alternative. */
  html?: string;
  attachments?: EmailAttachment[];
  /** Reply-To header (Resend `reply_to`). When set, broker replies route to this
   *  address instead of the From — the Dunning Reply Agent points it at the
   *  inbound-parsing address so replies land on the webhook. Omitted → no header
   *  (today's behavior unchanged). */
  replyTo?: string;
}

/** The result of a send attempt. `ok` is the old boolean contract (true =
 *  dispatched to Resend). `messageId` is Resend's outbound message id from the
 *  201 response JSON `{id}` — the threading anchor stored on a DunningEvent for
 *  inbound reply matching; null on any failure/skip or when Resend returns no id.
 *  `attempted` tells whether transport started. `ambiguous` is narrower: true
 *  only when this process cannot know whether Resend accepted the request (for
 *  example a timeout or provider 5xx). A provider 4xx response is attempted but
 *  definitive, so a corrected later request may retry; an ambiguous result must
 *  keep its idempotency claim to prevent duplicate delivery. */
export interface SendEmailResult {
  ok: boolean;
  messageId: string | null;
  attempted: boolean;
  ambiguous: boolean;
}

export type EmailDeliveryReadiness =
  | { ready: true }
  | { ready: false; code: "EMAIL_API_KEY_MISSING" | "EMAIL_SENDER_NOT_CONFIGURED" | "EMAIL_DISABLED_FOR_ORG" | "EMAIL_ORG_REQUIRED"; message: string };

/**
 * Production must never fall through to Resend's testing-only onboarding
 * sender. That address can send only to the Resend account owner, so presenting
 * it as a real driver/broker delivery path creates a guaranteed provider 403.
 */
export function emailDeliveryReadiness(orgId?: string): EmailDeliveryReadiness {
  // Deployment-level opt-out for explicitly named companies only. An absent
  // list preserves existing behavior; no shared credentials or defaults change.
  const disabledOrgs = (process.env.RESEND_DISABLED_ORG_IDS ?? "")
    .split(",").map((id) => id.trim()).filter(Boolean);
  if (disabledOrgs.length > 0 && !orgId?.trim()) {
    return { ready: false, code: "EMAIL_ORG_REQUIRED", message: "Email delivery requires a company." };
  }
  if (orgId && disabledOrgs.includes(orgId)) {
    return { ready: false, code: "EMAIL_DISABLED_FOR_ORG", message: "Email delivery is turned off for this company." };
  }
  if (!process.env.RESEND_API_KEY) {
    return {
      ready: false,
      code: "EMAIL_API_KEY_MISSING",
      message: "Email delivery is not configured. Add the Resend API key and try again.",
    };
  }
  if (process.env.VERCEL_ENV === "production" && !process.env.RESEND_FROM?.trim()) {
    return {
      ready: false,
      code: "EMAIL_SENDER_NOT_CONFIGURED",
      message: "Email delivery is not configured. Verify a sending domain in Resend and set RESEND_FROM in Production.",
    };
  }
  return { ready: true };
}

/** The verified-domain sender; local/test use may fall back to the sandbox. */
function fromAddress(): string {
  return process.env.RESEND_FROM || "Billing Clerk <onboarding@resend.dev>";
}

export async function sendEmail(
  to: string,
  subject: string,
  body: string,
  options?: SendEmailOptions
): Promise<SendEmailResult> {
  const readiness = emailDeliveryReadiness(options?.orgId);
  if (!readiness.ready) {
    console.warn(`[email] ${readiness.code} — skipping email send.`);
    return { ok: false, messageId: null, attempted: false, ambiguous: false };
  }
  const apiKey = process.env.RESEND_API_KEY!;
  try {
    const payload: Record<string, unknown> = {
      from: fromAddress(),
      to,
      subject,
      text: body,
      html: options?.html ?? plainEmailHtml(subject, body),
    };
    if (options?.replyTo) payload.reply_to = options.replyTo;
    if (options?.attachments && options.attachments.length > 0) {
      payload.attachments = options.attachments.map((a) => ({
        filename: a.filename,
        content: a.content.toString("base64"),
      }));
    }
    const res = await fetchWithTimeout("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      timeoutMs: 10_000,
    });
    if (res.ok) {
      console.log(`✅ Email sent to ${to}`);
      // Resend's 200/201 body is `{ id: "<uuid>" }` — the outbound message id,
      // the threading anchor for inbound reply matching. Parse defensively: a
      // malformed/absent body must NOT flip a successful send to a failure, so
      // any parse problem yields messageId=null while ok stays true.
      let messageId: string | null = null;
      try {
        const json = (await res.json()) as { id?: unknown };
        if (typeof json?.id === "string") messageId = json.id;
      } catch {
        /* body wasn't JSON / already consumed — send still succeeded */
      }
      return { ok: true, messageId, attempted: true, ambiguous: false };
    }
    captureError(new Error(`Resend API error (${res.status}): ${await res.text()}`), {
      scope: "email.send",
      extra: { to, subject },
    });
    // A 4xx is a provider-confirmed rejection (safe to retry after correction).
    // A 5xx may occur after the provider accepted work, so keep the claim as
    // Unknown rather than risking a duplicate send.
    return {
      ok: false,
      messageId: null,
      attempted: true,
      ambiguous: res.status >= 500,
    };
  } catch (e) {
    captureError(e, { scope: "email.send", extra: { to, subject } });
    // A thrown fetch/timeout is AMBIGUOUS: the request body may have reached
    // Resend before the 10s client-side timeout fired — attempted stays true.
    return { ok: false, messageId: null, attempted: true, ambiguous: true };
  }
}
