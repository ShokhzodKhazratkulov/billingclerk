/**
 * THE TWO SURVIVORS OF `src/lib/ar-agent/send-dispatch.ts`, moved here unchanged
 * when the legacy AR dispatcher was deleted (R11).
 *
 * `send-dispatch.ts` was the whole legacy send sandwich: the `AgentAction` claim,
 * the send lease, the dispatch-record pin, the Gmail call and the finalize. All
 * of that is now `src/lib/inbox/executor-remote.ts` plus
 * `src/lib/inbox/actions/handlers/ar-dunning*.ts`, which R7 ported with the
 * measured guards intact (exact-equality lease CAS, single-statement dispatch
 * stamp, `stamped !== 1 ⇒ stop`, `FinalizeLostRace` rollback).
 *
 * These two functions are the parts of it that were never about `AgentAction` at
 * all, and the R7 handlers already import both. Leaving them in a module whose
 * every other export was dead would have kept the legacy dispatcher alive as a
 * dependency of the new one — REUSE-OR-DIE, and these two are the reuse.
 *
 * PURE-ish: no `db`, no `with-org`. Both are content/classification functions
 * over values the caller already holds.
 */
import "server-only";

import { hashGmailSendPayload } from "@/lib/gmail/send-attempt";
import { isAmbiguousGmailSendFailure } from "@/lib/gmail/send-message";
import { GmailConnectionError } from "@/lib/gmail/client-error";

/**
 * The content fingerprint stored with the attempt. A retry whose content drifted
 * lands on `kind:"conflict"` and is refused rather than sent.
 *
 * `includeSignature: false` — the dunning templates carry their own sign-off, so
 * appending the mailbox signature would double it. `mode: "New"` — AR always
 * starts a fresh thread, and the mode is inside the hash so a future switch to
 * "Reply" reads as a content change instead of silently reusing a key.
 */
export function hashArDunningPayload(args: {
  connectionId: string;
  to: string;
  subject: string;
  body: string;
}): string {
  return hashGmailSendPayload({
    connectionId: args.connectionId,
    mode: "New",
    to: [args.to],
    cc: [],
    subject: args.subject,
    body: args.body,
    bodyHtml: undefined,
    includeSignature: false,
    attachments: [],
  });
}

/**
 * GOOGLE'S OWN rate-limit reasons, as written into the error body by Gmail
 * itself. Nothing else in the tree may be added here: this set is the whole
 * evidence for calling a 429 a provable non-send.
 */
const GMAIL_RATE_LIMIT_REASONS = new Set([
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "RESOURCE_EXHAUSTED",
]);

/**
 * Classify a `sendGmailMessage` throw for the AR ledger (§D-Δ5).
 *
 * `isAmbiguousGmailSendFailure` is deliberately NOT edited — customer-update
 * depends on its current semantics — so the one AR-specific narrowing lives
 * here, at the AR boundary.
 *
 * A 429 that GMAIL ITSELF wrote means Gmail refused the request outright:
 * nothing was queued. Counting it as ambiguous would spend a cap slot and a
 * four-day cooldown on a message that provably does not exist, so a
 * twenty-minute rate-limit window would suppress the org's collections for a day
 * and every touched broker for four — §G's first invariant, inverted.
 *
 * BUT THE STATUS ALONE DOES NOT PROVE THAT (MAJOR 6). `gmailFetch` stamps
 * `requestStage:"response"` on ANY non-2xx, so a 429 synthesised by a proxy in
 * front of googleapis.com AFTER Gmail accepted the message is indistinguishable
 * from Gmail's own — and `failed` leaves no cap slot, no cooldown and no
 * `priorSends` trace, so the identical email would go out 24h later against a
 * 4-day floor. The reclassification therefore additionally requires Google's own
 * machine-readable reason from the response body (`providerReason`, captured in
 * client.ts). No reason, or a reason we do not recognise → `unknown`, which is
 * the conservative direction and what send-message.ts's standing comment
 * ("conservatively block automatic replay") asks for.
 *
 * ONLY a body-confirmed 429 is reclassified. `dispatch` and `response_parse`
 * stay ambiguous (bytes may have left / Gmail returned 2xx). 408 stays ambiguous
 * — the request body was fully written before the timeout. 409/425/>=500 stay
 * ambiguous — Gmail may have queued the work after receiving the request.
 */
export function classifyArSendFailure(error: unknown): {
  outcome: "failed" | "unknown";
  errorCode: string;
} {
  const code = error instanceof GmailConnectionError ? error.code : "send_error";
  if (
    error instanceof GmailConnectionError &&
    error.requestStage === "response" &&
    error.providerHttpStatus === 429 &&
    error.providerReason !== null &&
    GMAIL_RATE_LIMIT_REASONS.has(error.providerReason)
  ) {
    return { outcome: "failed", errorCode: "gmail_rate_limited" };
  }
  return {
    outcome: isAmbiguousGmailSendFailure(error) ? "unknown" : "failed",
    errorCode: code,
  };
}
