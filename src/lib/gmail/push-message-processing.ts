/**
 * Shared terminal-processing gate for Gmail history and stale-history recovery.
 *
 * A caller may checkpoint provider pagination only after this function returns:
 * every reference then has a terminal classification and terminal Recon
 * ingestion outcome. Both ledgers are idempotent across retries.
 */
import "server-only";
import { readGmailClassificationProgress } from "@/lib/gmail/classification-progress";
import { ensureGmailCategoryLabels } from "@/lib/gmail/labels";
import { GmailPushRetryableError } from "@/lib/gmail/push-errors";
import { drainGmailReconBridge } from "@/lib/gmail/recon-bridge";
import {
  classifyGmailMessageRef,
  type GmailMessageRef,
} from "@/lib/gmail/sync";
import { partitionGmailMessageRefsByIntake } from "@/lib/gmail/intake-policy";
import {
  canStartGmailWork,
  GMAIL_API_READ_RESERVATION_MS,
  GMAIL_CLASSIFICATION_RESERVATION_MS,
} from "@/lib/gmail/work-deadline";

export const MAX_GMAIL_CLASSIFICATIONS_PER_PUSH = 3;

export interface GmailMessageProcessingResult {
  classified: number;
  review: number;
  skipped: number;
  failed: number;
}

export async function processGmailMessageRefs(args: {
  orgId: string;
  connectionId: string;
  historyId: string;
  messages: readonly GmailMessageRef[];
  /**
   * Required capability assertion: every reference came from a Gmail API
   * request constrained to INBOX. Omitting this assertion fails safely by
   * making the intake gate resolve current labels instead of assuming them.
   */
  knownInbox: true;
  deadlineAtMs?: number;
}): Promise<GmailMessageProcessingResult> {
  const intake = await partitionGmailMessageRefsByIntake({
    orgId: args.orgId,
    connectionId: args.connectionId,
    messages: args.messages,
    knownInbox: args.knownInbox === true,
  });
  const acceptedMessages = intake.accepted;
  const progress = await readGmailClassificationProgress({
    orgId: args.orgId,
    connectionId: args.connectionId,
    messages: acceptedMessages,
  });
  if (progress.threadMismatchIds.size > 0) {
    throw new GmailPushRetryableError(
      "Gmail history disagreed with the durable message thread",
      "malformed_history"
    );
  }

  const hasWork = acceptedMessages.some(
    (message) =>
      !progress.terminalOutcomes.has(message.id) &&
      !progress.pendingIds.has(message.id)
  );
  if (
    hasWork &&
    args.deadlineAtMs !== undefined &&
    !canStartGmailWork(args.deadlineAtMs, GMAIL_API_READ_RESERVATION_MS)
  ) {
    throw new GmailPushRetryableError(
      "Gmail classification stopped before the route deadline",
      "deadline_reached"
    );
  }
  const labels = hasWork
    ? await ensureGmailCategoryLabels(args.orgId, args.connectionId)
    : null;
  let classified = 0;
  let review = 0;
  const terminalSkipped = [...progress.terminalOutcomes.values()].filter(
    (outcome) => outcome === "skipped"
  ).length;
  let skipped = intake.excluded.length + terminalSkipped;
  let failed = progress.terminalOutcomes.size - terminalSkipped;
  let attempts = 0;
  let hasPending = progress.pendingIds.size > 0;
  let hasUnvisited = false;
  let deadlineReached = false;

  for (const message of acceptedMessages) {
    if (
      progress.terminalOutcomes.has(message.id) ||
      progress.pendingIds.has(message.id)
    ) {
      continue;
    }
    if (attempts >= MAX_GMAIL_CLASSIFICATIONS_PER_PUSH) {
      hasUnvisited = true;
      break;
    }
    if (
      args.deadlineAtMs !== undefined &&
      !canStartGmailWork(
        args.deadlineAtMs,
        GMAIL_CLASSIFICATION_RESERVATION_MS
      )
    ) {
      hasUnvisited = true;
      deadlineReached = true;
      break;
    }
    attempts += 1;
    const result = await classifyGmailMessageRef({
      orgId: args.orgId,
      connectionId: args.connectionId,
      message,
      labels: labels!,
      policy: intake.policy,
    });
    if (!result.terminal || result.outcome === "pending") {
      hasPending = true;
    } else if (result.outcome === "classified") {
      classified += 1;
    } else if (result.outcome === "review") {
      review += 1;
    } else if (result.outcome === "failed") {
      failed += 1;
    } else {
      skipped += 1;
    }
  }

  if (hasPending) {
    throw new GmailPushRetryableError(
      "Gmail message classification is still in progress",
      "classification_pending"
    );
  }
  if (deadlineReached) {
    throw new GmailPushRetryableError(
      "Gmail classification stopped before the route deadline",
      "deadline_reached"
    );
  }
  if (hasUnvisited) {
    throw new GmailPushRetryableError(
      "Gmail push classification bound reached",
      "classification_limit"
    );
  }

  if (acceptedMessages.length > 0) {
    await drainGmailReconBridge({
      orgId: args.orgId,
      connectionId: args.connectionId,
      historyId: args.historyId,
      messages: acceptedMessages,
      ...(args.deadlineAtMs !== undefined
        ? { deadlineAtMs: args.deadlineAtMs }
        : {}),
    });
  }

  return { classified, review, skipped, failed };
}
