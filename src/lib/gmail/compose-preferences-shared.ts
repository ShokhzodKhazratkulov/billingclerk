import type {
  GmailConnectionSummary,
  GmailReplyCcMode,
  GmailSendConfirmationMode,
  GmailSendMode,
} from "@/lib/gmail/types";

export function gmailSendRequiresConfirmation(
  preference: GmailSendConfirmationMode,
  mode: GmailSendMode,
  hasReplyThread = false
): boolean {
  return (
    preference === "Always" ||
    (preference === "Replies" &&
      (hasReplyThread || mode === "Reply" || mode === "ReplyAll"))
  );
}

export function gmailReplyCcDecision(
  preference: GmailReplyCcMode,
  hasCcRecipients: boolean
): "reply" | "reply-all" | "ask" {
  if (!hasCcRecipients || preference === "Never") return "reply";
  return preference === "Always" ? "reply-all" : "ask";
}

export function gmailSignatureDefault(
  connection: Pick<
    GmailConnectionSummary,
    "signatureEnabled" | "signatureOnNew" | "signatureOnReply"
  >,
  mode: GmailSendMode
): boolean {
  if (!connection.signatureEnabled) return false;
  return mode === "Reply" || mode === "ReplyAll"
    ? connection.signatureOnReply
    : connection.signatureOnNew;
}
