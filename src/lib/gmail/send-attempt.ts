/**
 * Claim/finalize ledger for irreversible Gmail sends.
 *
 * The row is claimed before touching Gmail. A duplicate requestId is never sent
 * twice: Sent replays the provider IDs, Processing/Unknown stays ambiguous, and
 * a definite Failed attempt may be claimed again with an atomic status CAS.
 * Only bounded hashes/IDs are persisted—never recipients or message content.
 */
import "server-only";
import { createHash } from "node:crypto";
import { isUniqueViolation } from "@/lib/prisma-errors";
import type { GmailOutgoingAttachment } from "@/lib/gmail/mime";
import type { GmailSendMode } from "@/lib/gmail/types";
import { withOrg } from "@/lib/with-org";

export type GmailSendClaim =
  | { kind: "claimed"; attemptId: string; payloadHash: string }
  | {
      kind: "sent";
      // The replayed attempt's own id. Carried so a caller that must record WHICH
      // ledger row proves the send (the AR dunning path's DunningEvent.sendAttemptId)
      // can do so on the replay arm too, instead of leaving a hole in its evidence
      // chain at precisely the path that exists to avoid re-sending. Already
      // selected below — no extra read.
      attemptId: string;
      gmailMessageId: string;
      gmailThreadId: string;
      payloadHash: string;
    }
  | { kind: "unknown"; payloadHash: string }
  | { kind: "conflict"; payloadHash: string };

function attachmentDigest(attachment: GmailOutgoingAttachment) {
  return {
    filename: attachment.filename,
    contentType: attachment.contentType,
    size: attachment.bytes.byteLength,
    sha256: createHash("sha256").update(attachment.bytes).digest("hex"),
  };
}

export function hashGmailSendPayload(args: {
  connectionId: string;
  mode: GmailSendMode;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  bodyHtml?: string;
  includeSignature: boolean;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  attachments: GmailOutgoingAttachment[];
}): string {
  const canonical = JSON.stringify({
    connectionId: args.connectionId,
    mode: args.mode,
    to: args.to,
    cc: args.cc,
    subject: args.subject,
    body: args.body,
    bodyHtml: args.bodyHtml ?? null,
    includeSignature: args.includeSignature,
    threadId: args.threadId ?? null,
    inReplyTo: args.inReplyTo ?? null,
    references: args.references ?? null,
    attachments: args.attachments.map(attachmentDigest),
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export async function claimGmailSend(args: {
  orgId: string;
  userId: string;
  connectionId: string;
  requestId: string;
  payloadHash: string;
  mode: GmailSendMode;
}): Promise<GmailSendClaim> {
  try {
    const row = await withOrg(args.orgId, (tx) =>
      tx.gmailSendAttempt.create({
        data: {
          orgId: args.orgId,
          userId: args.userId,
          gmailConnectionId: args.connectionId,
          requestId: args.requestId,
          payloadHash: args.payloadHash,
          mode: args.mode,
        },
        select: { id: true },
      })
    );
    return {
      kind: "claimed",
      attemptId: row.id,
      payloadHash: args.payloadHash,
    };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }

  return withOrg(args.orgId, async (tx) => {
    const existing = await tx.gmailSendAttempt.findUnique({
      where: {
        gmailConnectionId_userId_requestId: {
          gmailConnectionId: args.connectionId,
          userId: args.userId,
          requestId: args.requestId,
        },
      },
      select: {
        id: true,
        payloadHash: true,
        status: true,
        gmailMessageId: true,
        gmailThreadId: true,
      },
    });
    if (!existing || existing.payloadHash !== args.payloadHash) {
      return { kind: "conflict", payloadHash: args.payloadHash };
    }
    if (
      existing.status === "Sent" &&
      existing.gmailMessageId &&
      existing.gmailThreadId
    ) {
      return {
        kind: "sent",
        attemptId: existing.id,
        gmailMessageId: existing.gmailMessageId,
        gmailThreadId: existing.gmailThreadId,
        payloadHash: args.payloadHash,
      };
    }
    if (existing.status !== "Failed") {
      return { kind: "unknown", payloadHash: args.payloadHash };
    }

    const reclaimed = await tx.gmailSendAttempt.updateMany({
      where: {
        id: existing.id,
        orgId: args.orgId,
        status: "Failed",
        payloadHash: args.payloadHash,
      },
      data: {
        status: "Processing",
        gmailMessageId: null,
        gmailThreadId: null,
      },
    });
    return reclaimed.count === 1
      ? {
          kind: "claimed",
          attemptId: existing.id,
          payloadHash: args.payloadHash,
        }
      : { kind: "unknown", payloadHash: args.payloadHash };
  });
}

export async function finishGmailSendAttempt(args: {
  orgId: string;
  attemptId: string;
  status: "Sent" | "Unknown" | "Failed";
  gmailMessageId?: string;
  gmailThreadId?: string;
}): Promise<boolean> {
  const updated = await withOrg(args.orgId, (tx) =>
    tx.gmailSendAttempt.updateMany({
      where: {
        id: args.attemptId,
        orgId: args.orgId,
        status: "Processing",
      },
      data: {
        status: args.status,
        gmailMessageId:
          args.status === "Sent" ? args.gmailMessageId ?? null : null,
        gmailThreadId:
          args.status === "Sent" ? args.gmailThreadId ?? null : null,
      },
    })
  );
  return updated.count === 1;
}
