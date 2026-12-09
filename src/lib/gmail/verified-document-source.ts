/**
 * Resolve source-email pointers that are safe to render for one signed-in user.
 *
 * Two proof paths are accepted:
 *  1. GmailDocumentSource — trusted server-written proof tied to the archived
 *     Document and guarded by an equal-SHA database constraint.
 *  2. The pre-migration JSON pointer — only when an exact Gmail API ingestion
 *     receipt corroborates the connection/message/thread triple.
 *
 * In both cases the current reader must still be allowed to view that mailbox.
 * Provider ids are metadata from a private inbox; org membership alone is not
 * permission to expose them.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import type { OrgSession } from "@/lib/require-auth";
import {
  canUseGmailConnection,
  GMAIL_ACCESS_MODES,
  type GmailAccessMode,
} from "@/lib/gmail/access";
import { GMAIL_CONNECTION_STATUSES } from "@/lib/gmail/types";

export interface GmailSourcePointer {
  connectionId: string;
  messageId: string;
  threadId: string;
}

export interface GmailSourceRequest {
  key: string;
  documentId: string | null;
  claimedSource: GmailSourcePointer | null;
}

export function gmailSourceKey(source: GmailSourcePointer): string {
  return `${source.connectionId}\u0000${source.messageId}\u0000${source.threadId}`;
}

function asAccessMode(value: string): GmailAccessMode | null {
  return (GMAIL_ACCESS_MODES as readonly string[]).includes(value)
    ? (value as GmailAccessMode)
    : null;
}

export async function resolveViewableGmailSources(
  tx: Prisma.TransactionClient,
  actor: OrgSession | null,
  requests: readonly GmailSourceRequest[]
): Promise<Map<string, GmailSourcePointer>> {
  const resolved = new Map<string, GmailSourcePointer>();
  if (actor === null || requests.length === 0) return resolved;

  const documentIds = [
    ...new Set(
      requests
        .map((request) => request.documentId)
        .filter((id): id is string => id !== null)
    ),
  ];
  const documentSources =
    documentIds.length === 0
      ? []
      : await tx.gmailDocumentSource.findMany({
          where: { orgId: actor.orgId, documentId: { in: documentIds } },
          select: {
            documentId: true,
            gmailConnectionId: true,
            gmailMessageId: true,
            gmailThreadId: true,
            documentSha256: true,
            gmailRawSha256: true,
            document: { select: { sha256: true } },
          },
        });
  const trustedByDocument = new Map<string, GmailSourcePointer>();
  for (const source of documentSources) {
    // The migration enforces this equality too. Keep the read fail-closed if a
    // future drifted database ever loses that constraint.
    if (
      source.documentSha256 !== source.gmailRawSha256 ||
      source.documentSha256 !== source.document.sha256
    ) continue;
    trustedByDocument.set(source.documentId, {
      connectionId: source.gmailConnectionId,
      messageId: source.gmailMessageId,
      threadId: source.gmailThreadId,
    });
  }

  const claimedCandidates = new Map<string, GmailSourcePointer>();
  for (const request of requests) {
    if (request.documentId && trustedByDocument.has(request.documentId)) continue;
    if (request.claimedSource) {
      claimedCandidates.set(gmailSourceKey(request.claimedSource), request.claimedSource);
    }
  }
  const receiptKeys = new Set<string>();
  if (claimedCandidates.size > 0) {
    const receipts = await tx.gmailReconIngestion.findMany({
      where: {
        orgId: actor.orgId,
        OR: [...claimedCandidates.values()].map((source) => ({
          gmailConnectionId: source.connectionId,
          gmailMessageId: source.messageId,
          gmailThreadId: source.threadId,
        })),
      },
      select: {
        gmailConnectionId: true,
        gmailMessageId: true,
        gmailThreadId: true,
      },
    });
    for (const receipt of receipts) {
      receiptKeys.add(
        gmailSourceKey({
          connectionId: receipt.gmailConnectionId,
          messageId: receipt.gmailMessageId,
          threadId: receipt.gmailThreadId,
        })
      );
    }
  }

  const candidateByRequest = new Map<string, GmailSourcePointer>();
  for (const request of requests) {
    const trusted = request.documentId
      ? trustedByDocument.get(request.documentId) ?? null
      : null;
    if (trusted) {
      candidateByRequest.set(request.key, trusted);
      continue;
    }
    if (
      request.claimedSource &&
      receiptKeys.has(gmailSourceKey(request.claimedSource))
    ) {
      candidateByRequest.set(request.key, request.claimedSource);
    }
  }

  const connectionIds = [
    ...new Set([...candidateByRequest.values()].map((source) => source.connectionId)),
  ];
  if (connectionIds.length === 0) return resolved;
  const connections = await tx.gmailConnection.findMany({
    where: {
      orgId: actor.orgId,
      id: { in: connectionIds },
      // Revoked mailboxes retain audit rows but never emit provider navigation.
      status: { not: GMAIL_CONNECTION_STATUSES.REVOKED }, // prisma-not-ok: status is NOT NULL.
    },
    select: {
      id: true,
      connectedByUserId: true,
      accessMode: true,
      inboxGrants: { select: { role: true, userId: true } },
    },
  });
  const viewableConnectionIds = new Set<string>();
  for (const connection of connections) {
    const accessMode = asAccessMode(connection.accessMode);
    if (
      accessMode &&
      canUseGmailConnection(
        actor,
        { ...connection, accessMode },
        "view"
      )
    ) {
      viewableConnectionIds.add(connection.id);
    }
  }

  for (const [key, source] of candidateByRequest) {
    if (viewableConnectionIds.has(source.connectionId)) resolved.set(key, source);
  }
  return resolved;
}
