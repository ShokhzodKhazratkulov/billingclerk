import type { GmailComposeDraft } from "@/components/email/email-compose-dialog";
import type {
  GmailCustomerUpdateDraft,
  GmailMessageDetail,
} from "@/lib/gmail/types";
import { parseMailboxAddresses } from "@/lib/gmail/address-list";

function externalAddresses(
  values: (string | null | undefined)[],
  accountEmail: string,
  excluded = new Set<string>()
): string[] {
  const account = accountEmail.trim().toLowerCase();
  const seen = new Set(excluded);
  const result: string[] = [];
  for (const value of values) {
    for (const address of parseMailboxAddresses(value)) {
      if (address === account || seen.has(address)) continue;
      seen.add(address);
      result.push(address);
    }
  }
  return result;
}

function isOutbound(
  message: GmailMessageDetail,
  accountEmail: string
): boolean {
  const account = accountEmail.trim().toLowerCase();
  return (
    message.labelIds.includes("SENT") ||
    parseMailboxAddresses(message.from).some((address) => address === account)
  );
}

function replyMetadata(
  message: GmailMessageDetail
): Pick<
  GmailComposeDraft,
  "subject" | "threadId" | "inReplyTo" | "references"
> {
  const messageId = message.messageId ?? undefined;
  const references = [message.references, messageId]
    .filter(Boolean)
    .join(" ")
    .trim();
  return {
    subject: /^\s*re:/i.test(message.subject)
      ? message.subject
      : `Re: ${message.subject}`,
    threadId: message.threadId,
    inReplyTo: messageId,
    references: references || undefined,
  };
}

function primaryReplyAddresses(
  message: GmailMessageDetail,
  accountEmail: string
): string[] {
  const replyTo = externalAddresses([message.replyTo], accountEmail);
  return replyTo.length > 0
    ? replyTo
    : externalAddresses([message.from], accountEmail);
}

function recipientDraft(
  message: GmailMessageDetail,
  to: string[],
  cc: string[]
): GmailComposeDraft | null {
  let resolvedTo = to;
  let resolvedCc = cc;
  if (resolvedTo.length === 0 && resolvedCc.length > 0) {
    resolvedTo = resolvedCc;
    resolvedCc = [];
  }
  if (resolvedTo.length === 0) return null;
  return {
    to: resolvedTo.join(", "),
    cc: resolvedCc.length > 0 ? resolvedCc.join(", ") : undefined,
    ...replyMetadata(message),
  };
}

export function buildReplyDraft(
  messages: GmailMessageDetail[],
  accountEmail: string
): GmailComposeDraft | null {
  const latest = messages.at(-1);
  if (!latest) return null;

  let to: string[] = [];
  let cc: string[] = [];
  if (isOutbound(latest, accountEmail)) {
    to = externalAddresses([latest.to], accountEmail);
    const alreadyTo = new Set(to);
    cc = externalAddresses([latest.cc], accountEmail, alreadyTo);
  } else {
    to = primaryReplyAddresses(latest, accountEmail);
  }

  return recipientDraft(latest, to, cc);
}

export function buildReplyAllDraft(
  messages: GmailMessageDetail[],
  accountEmail: string
): GmailComposeDraft | null {
  const latest = messages.at(-1);
  if (!latest) return null;

  let to: string[];
  let cc: string[];
  if (isOutbound(latest, accountEmail)) {
    to = externalAddresses([latest.to], accountEmail);
    cc = externalAddresses([latest.cc], accountEmail, new Set(to));
  } else {
    to = primaryReplyAddresses(latest, accountEmail);
    cc = externalAddresses(
      [latest.to, latest.cc],
      accountEmail,
      new Set(to)
    );
  }
  return recipientDraft(latest, to, cc);
}

export function buildMessageActionDrafts(
  message: GmailMessageDetail,
  accountEmail: string
): {
  replyAll: GmailComposeDraft | null;
  forward: GmailComposeDraft | null;
} {
  return {
    replyAll: buildReplyAllDraft([message], accountEmail),
    forward: buildForwardDraft([message]),
  };
}

/**
 * A Gmail reply must retain the subject and RFC threading headers it was built
 * from. AI may supply body copy, but a changed AI subject cannot be attached to
 * an existing Gmail thread.
 */
export function buildCustomerUpdateReplyDraft(
  replyDraft: GmailComposeDraft,
  update: GmailCustomerUpdateDraft
): GmailComposeDraft {
  return {
    ...replyDraft,
    mode: "Reply",
    body: update.body,
    bodyHtml: undefined,
  };
}

export function buildCcAwareReplyDraft(args: {
  reply: GmailComposeDraft;
  replyAll: GmailComposeDraft | null;
  includeCc: boolean;
  content?: GmailComposeDraft;
}): GmailComposeDraft {
  const useReplyAll = args.includeCc && args.replyAll !== null;
  const base = useReplyAll ? args.replyAll! : args.reply;
  const content = args.content;
  return {
    ...base,
    mode: useReplyAll ? "ReplyAll" : "Reply",
    cc: useReplyAll ? base.cc : undefined,
    ...(content?.body !== undefined ? { body: content.body } : {}),
    ...(content?.body !== undefined || content?.bodyHtml !== undefined
      ? { bodyHtml: content.bodyHtml }
      : {}),
  };
}

function forwardedSubject(subject: string): string {
  return /^\s*(fw|fwd):/i.test(subject) ? subject : `Fwd: ${subject}`;
}

function forwardedBody(message: GmailMessageDetail): string {
  const headers = [
    "---------- Forwarded message ---------",
    `From: ${message.from || "Unknown sender"}`,
    ...(message.date ? [`Date: ${message.date}`] : []),
    `Subject: ${message.subject || "(no subject)"}`,
    ...(message.to ? [`To: ${message.to}`] : []),
    ...(message.cc ? [`Cc: ${message.cc}`] : []),
  ];
  return [...headers, "", message.bodyText].join("\n");
}

export function buildForwardDraft(
  messages: GmailMessageDetail[]
): GmailComposeDraft | null {
  const latest = messages.at(-1);
  if (!latest) return null;
  return {
    subject: forwardedSubject(latest.subject),
    body: forwardedBody(latest),
  };
}
