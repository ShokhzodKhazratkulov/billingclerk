/**
 * Bulk view of the durable Gmail classification ledger.
 *
 * Large Gmail history records are replayed until every referenced message has
 * reached a terminal state. Reading that state one message at a time makes the
 * final retries slower on every pass, so this module partitions a whole record
 * with bounded `IN (...)` queries under one tenant-scoped transaction.
 */
import "server-only";
import { withOrg } from "@/lib/with-org";
import {
  GMAIL_CLASSIFICATION_EXHAUSTED_DATA,
  GMAIL_CLASSIFIER_VERSION,
  MAX_CLASSIFICATION_ATTEMPTS,
  PROCESSING_STALE_MS,
  type GmailMessageRef,
} from "@/lib/gmail/sync";

const CLASSIFICATION_LOOKUP_CHUNK_SIZE = 500;

export type GmailTerminalClassificationOutcome = "skipped" | "failed";

export interface GmailClassificationProgress {
  terminalOutcomes: Map<string, GmailTerminalClassificationOutcome>;
  pendingIds: Set<string>;
  threadMismatchIds: Set<string>;
}

export async function readGmailClassificationProgress(args: {
  orgId: string;
  connectionId: string;
  messages: readonly GmailMessageRef[];
}): Promise<GmailClassificationProgress> {
  const terminalOutcomes = new Map<
    string,
    GmailTerminalClassificationOutcome
  >();
  const pendingIds = new Set<string>();
  const threadMismatchIds = new Set<string>();
  const staleBefore = new Date(Date.now() - PROCESSING_STALE_MS);
  if (args.messages.length === 0) {
    return { terminalOutcomes, pendingIds, threadMismatchIds };
  }

  await withOrg(args.orgId, async (tx) => {
    for (
      let offset = 0;
      offset < args.messages.length;
      offset += CLASSIFICATION_LOOKUP_CHUNK_SIZE
    ) {
      const chunk = args.messages.slice(
        offset,
        offset + CLASSIFICATION_LOOKUP_CHUNK_SIZE
      );
      const messageIds = chunk.map((message) => message.id);
      const expectedThreads = new Map(
        chunk.map((message) => [message.id, message.threadId])
      );

      // A worker can die after claiming its final attempt. Seal those abandoned
      // rows in bulk so a large record cannot require one transaction per row
      // merely to discover that its retry budget is exhausted.
      await tx.gmailClassification.updateMany({
        where: {
          orgId: args.orgId,
          gmailConnectionId: args.connectionId,
          classifierVersion: GMAIL_CLASSIFIER_VERSION,
          gmailMessageId: { in: messageIds },
          status: "Processing",
          attempts: { gte: MAX_CLASSIFICATION_ATTEMPTS },
          updatedAt: { lte: staleBefore },
        },
        data: GMAIL_CLASSIFICATION_EXHAUSTED_DATA,
      });

      const rows = await tx.gmailClassification.findMany({
        where: {
          orgId: args.orgId,
          gmailConnectionId: args.connectionId,
          classifierVersion: GMAIL_CLASSIFIER_VERSION,
          gmailMessageId: { in: messageIds },
        },
        select: {
          gmailMessageId: true,
          gmailThreadId: true,
          status: true,
          attempts: true,
          updatedAt: true,
        },
      });

      for (const row of rows) {
        if (expectedThreads.get(row.gmailMessageId) !== row.gmailThreadId) {
          threadMismatchIds.add(row.gmailMessageId);
          continue;
        }
        if (row.status === "Applied" || row.status === "Review") {
          terminalOutcomes.set(row.gmailMessageId, "skipped");
        } else if (
          row.status === "Failed" &&
          row.attempts >= MAX_CLASSIFICATION_ATTEMPTS
        ) {
          terminalOutcomes.set(row.gmailMessageId, "failed");
        } else if (
          row.status === "Processing" &&
          row.updatedAt.getTime() > staleBefore.getTime()
        ) {
          pendingIds.add(row.gmailMessageId);
        }
      }
    }
  });

  return { terminalOutcomes, pendingIds, threadMismatchIds };
}
