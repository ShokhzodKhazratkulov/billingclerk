/**
 * Bounded Gmail classification sweep.
 *
 * Pub/Sub history processing is the primary ingestion path. This manual,
 * bounded recent-INBOX sweep remains a user-triggered recovery/backfill tool
 * and relies on GmailClassification's unique key for idempotency. It must never
 * advance the Pub/Sub history cursor.
 */
import "server-only";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { gmailFetch } from "@/lib/gmail/client";
import { classifyGmailMessage } from "@/lib/gmail/classify";
import {
  GmailClassificationBoundaryError,
  readClassifiableGmailMessage,
  revalidateGmailClassificationBoundary,
} from "@/lib/gmail/classification-boundary";
import {
  GmailClassificationIntakeExcluded,
  releaseExcludedClassification,
} from "@/lib/gmail/classification-intake";
import {
  applyGmailCategoryLabel,
  ensureGmailCategoryLabels,
} from "@/lib/gmail/labels";
import { buildGmailSearchQuery } from "@/lib/gmail/search-query";
import {
  GMAIL_CONNECTION_STATUSES,
  type GmailCategory,
  type GmailSyncResult,
} from "@/lib/gmail/types";
import {
  gmailMessageMatchesIntakePolicy,
  type GmailIntakePolicy,
} from "@/lib/gmail/intake-policy-shared";
import {
  partitionGmailMessageRefsByIntake,
  readGmailIntakePolicy,
} from "@/lib/gmail/intake-policy";
import type { GmailSyncCursor } from "@/lib/gmail/sync-continuation";
import { updateGmailSyncHealth } from "@/lib/gmail/sync-health";

export const GMAIL_CLASSIFIER_VERSION = 1;
export const MAX_MESSAGES_PER_SYNC = 10;
const MESSAGES_PER_PAGE = 50;
const MAX_MESSAGES_PER_SCAN = 500;
const MAX_PAGES_PER_SCAN = 20;
export const PROCESSING_STALE_MS = 10 * 60_000;
export const MAX_CLASSIFICATION_ATTEMPTS = 3;
export const GMAIL_CLASSIFICATION_EXHAUSTED_DATA = {
  status: "Failed",
  category: "ai-review",
  confidence: 0,
  reasoning: "Classification could not complete after repeated attempts.",
  lastErrorCode: "classification_attempts_exhausted",
} as const;
const INBOX_LOOKBACK_QUERY = "newer_than:7d";

export type GmailMessageClassificationOutcome =
  | "classified"
  | "review"
  | "skipped"
  | "pending"
  | "failed";

export interface GmailMessageClassificationResult {
  outcome: GmailMessageClassificationOutcome;
  terminal: boolean;
}

export interface GmailMessageRef {
  id: string;
  threadId: string;
  labelIds?: string[];
}

type GmailManagedLabels = Map<GmailCategory, string>;

type ClassificationClaim =
  | { kind: "claimed"; id: string }
  | {
      kind: "terminal";
      outcome: Extract<GmailMessageClassificationOutcome, "skipped" | "failed">;
    }
  | { kind: "pending" };

export type GmailHistoryCursorAdvance =
  | "advanced"
  | "already-current"
  | "conflict";

interface MessageList {
  messages?: { id: string; threadId: string }[];
  nextPageToken?: string;
}

async function claimClassification(args: {
  orgId: string;
  connectionId: string;
  messageId: string;
  threadId: string;
}): Promise<ClassificationClaim> {
  return withOrg(args.orgId, async (tx) => {
    const existing = await tx.gmailClassification.findFirst({
      where: {
        orgId: args.orgId,
        gmailConnectionId: args.connectionId,
        gmailMessageId: args.messageId,
        classifierVersion: GMAIL_CLASSIFIER_VERSION,
      },
      select: { id: true, status: true, attempts: true, updatedAt: true },
    });
    if (existing) {
      if (existing.status === "Applied" || existing.status === "Review") {
        return { kind: "terminal", outcome: "skipped" };
      }
      if (
        existing.status === "Failed" &&
        existing.attempts >= MAX_CLASSIFICATION_ATTEMPTS
      ) {
        return { kind: "terminal", outcome: "failed" };
      }
      const stillRunning =
        existing.status === "Processing" &&
        existing.updatedAt.getTime() > Date.now() - PROCESSING_STALE_MS;
      if (stillRunning) {
        return { kind: "pending" };
      }
      if (existing.attempts >= MAX_CLASSIFICATION_ATTEMPTS) {
        // A worker may crash after claiming its final attempt. Leaving that row
        // Processing would make every Pub/Sub redelivery wait forever. Seal it
        // as an auditable terminal failure by CAS; a concurrent winner that
        // changed the row makes this delivery retry and re-read instead.
        const terminal = await tx.gmailClassification.updateMany({
          where: {
            id: existing.id,
            orgId: args.orgId,
            status: existing.status,
            attempts: existing.attempts,
          },
          data: GMAIL_CLASSIFICATION_EXHAUSTED_DATA,
        });
        return terminal.count === 1
          ? { kind: "terminal", outcome: "failed" }
          : { kind: "pending" };
      }
      const claimed = await tx.gmailClassification.updateMany({
        where: {
          id: existing.id,
          orgId: args.orgId,
          status: existing.status,
          attempts: existing.attempts,
        },
        data: {
          status: "Processing",
          attempts: { increment: 1 },
          lastErrorCode: null,
        },
      });
      return claimed.count === 1
        ? { kind: "claimed", id: existing.id }
        : { kind: "pending" };
    }

    const claimed = await tx.gmailClassification.createMany({
      data: {
        orgId: args.orgId,
        gmailConnectionId: args.connectionId,
        gmailMessageId: args.messageId,
        gmailThreadId: args.threadId,
        classifierVersion: GMAIL_CLASSIFIER_VERSION,
        category: "ai-review",
        confidence: 0,
        reasoning: "Classification in progress.",
        status: "Processing",
        attempts: 1,
      },
      skipDuplicates: true,
    });
    if (claimed.count !== 1) return { kind: "pending" };
    const created = await tx.gmailClassification.findFirst({
      where: {
        orgId: args.orgId,
        gmailConnectionId: args.connectionId,
        gmailMessageId: args.messageId,
        classifierVersion: GMAIL_CLASSIFIER_VERSION,
      },
      select: { id: true },
    });
    return created?.id
      ? { kind: "claimed", id: created.id }
      : { kind: "pending" };
  });
}

async function settleClassification(args: {
  orgId: string;
  id: string;
  category: GmailCategory;
  confidence: number;
  reasoning: string;
  labelId: string;
}): Promise<void> {
  const settled = await withOrg(args.orgId, (tx) =>
    tx.gmailClassification.updateMany({
      where: { id: args.id, orgId: args.orgId, status: "Processing" },
      data: {
        category: args.category,
        confidence: args.confidence,
        reasoning: args.reasoning,
        gmailLabelId: args.labelId,
        status: args.category === "ai-review" ? "Review" : "Applied",
        classifiedAt: new Date(),
        lastErrorCode: null,
      },
    })
  );
  if (settled.count !== 1) {
    throw new Error("Gmail classification claim was lost before settlement");
  }
}

async function failClassification(
  orgId: string,
  id: string,
  code: string
): Promise<void> {
  await withOrg(orgId, (tx) =>
    tx.gmailClassification.updateMany({
      where: { id, orgId, status: "Processing" },
      data: { status: "Failed", lastErrorCode: code.slice(0, 80) },
    })
  );
}

/**
 * Classify one Gmail message under the shared idempotent claim/CAS policy.
 *
 * Push delivery uses `terminal` to decide whether it may advance Gmail's
 * history cursor. A fresh Processing row or a lost claim is deliberately
 * non-terminal, so a concurrent delivery retries instead of acknowledging
 * before the winning worker settles.
 */
export async function classifyGmailMessageRef(args: {
  orgId: string;
  connectionId: string;
  message: GmailMessageRef;
  labels: GmailManagedLabels;
  policy?: GmailIntakePolicy;
}): Promise<GmailMessageClassificationResult> {
  if (
    args.policy &&
    args.message.labelIds &&
    !gmailMessageMatchesIntakePolicy(args.message.labelIds, args.policy)
  ) {
    return { outcome: "skipped", terminal: true };
  }
  const claim = await claimClassification({
    orgId: args.orgId,
    connectionId: args.connectionId,
    messageId: args.message.id,
    threadId: args.message.threadId,
  });
  if (claim.kind === "pending") {
    return { outcome: "pending", terminal: false };
  }
  if (claim.kind === "terminal") {
    return { outcome: claim.outcome, terminal: true };
  }

  try {
    const message = await readClassifiableGmailMessage(args);
    let decision;
    try {
      decision = await classifyGmailMessage(message);
    } catch (error) {
      captureError(error, {
        scope: "gmail.sync.classifier",
        extra: {
          orgId: args.orgId,
          connectionId: args.connectionId,
          gmailMessageId: args.message.id,
        },
      });
      decision = {
        category: "ai-review" as const,
        confidence: 0,
        reasoning: "Automatic classification failed; manual review is required.",
      };
    }
    await revalidateGmailClassificationBoundary(args);
    const labelId = await applyGmailCategoryLabel({
      orgId: args.orgId,
      connectionId: args.connectionId,
      messageId: message.id,
      category: decision.category,
      labels: args.labels,
    });
    await settleClassification({
      orgId: args.orgId,
      id: claim.id,
      category: decision.category,
      confidence: decision.confidence,
      reasoning: decision.reasoning,
      labelId,
    });
    return {
      outcome: decision.category === "ai-review" ? "review" : "classified",
      terminal: true,
    };
  } catch (error) {
    if (error instanceof GmailClassificationIntakeExcluded) {
      await releaseExcludedClassification(args.orgId, claim.id);
      return { outcome: "skipped", terminal: true };
    }
    if (error instanceof GmailClassificationBoundaryError) {
      await failClassification(args.orgId, claim.id, error.code);
      captureError(error.cause ?? error, {
        scope: "gmail.sync.classification_boundary",
        extra: {
          orgId: args.orgId,
          connectionId: args.connectionId,
          gmailMessageId: args.message.id,
        },
      });
      throw error.cause ?? error;
    }
    captureError(error, {
      scope: "gmail.sync.classify",
      extra: {
        orgId: args.orgId,
        connectionId: args.connectionId,
        gmailMessageId: args.message.id,
      },
    });

    await failClassification(
      args.orgId,
      claim.id,
      error instanceof Error ? error.name : "classification_apply_error"
    );
    throw error;
  }
}

function parseHistoryId(value: string): bigint {
  if (!/^[1-9]\d*$/.test(value)) {
    throw new Error("Invalid Gmail history ID");
  }
  return BigInt(value);
}

/**
 * Advance a mailbox cursor with a monotonic compare-and-swap.
 *
 * `expectedHistoryId` proves that push processing read the history window from
 * the same cursor it is committing. Manual sweeps never advance this cursor.
 * A concurrent processor can win safely, but the cursor cannot move backwards.
 */
export async function advanceGmailHistoryCursor(args: {
  orgId: string;
  connectionId: string;
  nextHistoryId: string;
  expectedHistoryId: string | null;
}): Promise<GmailHistoryCursorAdvance> {
  const nextValue = parseHistoryId(args.nextHistoryId);

  return withOrg(args.orgId, async (tx) => {
    const current = await tx.gmailConnection.findFirst({
      where: {
        id: args.connectionId,
        orgId: args.orgId,
        status: GMAIL_CONNECTION_STATUSES.ACTIVE,
      },
      select: { historyId: true },
    });
    if (!current) throw new Error("Active Gmail connection not found");

    if (
      current.historyId &&
      parseHistoryId(current.historyId) >= nextValue
    ) {
      return "already-current";
    }
    if (current.historyId !== args.expectedHistoryId) {
      return "conflict";
    }

    const advanced = await tx.gmailConnection.updateMany({
      where: {
        id: args.connectionId,
        orgId: args.orgId,
        status: GMAIL_CONNECTION_STATUSES.ACTIVE,
        historyId: current.historyId,
      },
      data: {
        historyId: args.nextHistoryId,
        lastSyncAt: new Date(),
      },
    });
    if (advanced.count === 1) return "advanced";

    const winner = await tx.gmailConnection.findFirst({
      where: {
        id: args.connectionId,
        orgId: args.orgId,
        status: GMAIL_CONNECTION_STATUSES.ACTIVE,
      },
      select: { historyId: true },
    });
    if (
      winner?.historyId &&
      parseHistoryId(winner.historyId) >= nextValue
    ) {
      return "already-current";
    }
    return "conflict";
  });
}

export interface GmailSyncOptions {
  from?: string;
  to?: string;
  continuation?: GmailSyncCursor;
  onMessages?: (messages: readonly GmailMessageRef[]) => Promise<void>;
}

export interface GmailSyncSweepResult
  extends Omit<GmailSyncResult, "continuation"> {
  nextCursor: GmailSyncCursor | null;
}

export async function syncGmailConnection(
  orgId: string,
  connectionId: string,
  range?: GmailSyncOptions
): Promise<GmailSyncSweepResult> {
  const policy = await readGmailIntakePolicy(orgId, connectionId);
  let labels: GmailManagedLabels | null = null;
  let scanned = 0;
  let classified = 0;
  let review = 0;
  let skipped = 0;
  let failed = 0;
  let claimed = 0;
  let pages = 0;
  let pageToken = range?.continuation?.pageToken ?? undefined;
  let afterMessageId = range?.continuation?.afterMessageId ?? null;
  let retryCursor: GmailSyncCursor | null = null;
  let nextCursor: GmailSyncCursor | null = null;
  const searchQuery =
    range?.from || range?.to
      ? buildGmailSearchQuery({ from: range.from, to: range.to })
      : INBOX_LOOKBACK_QUERY;

  // Sequential by design: one org cannot burst paid model calls or simultaneous
  // Gmail modifications into its own rate limit. Pages let
  // an older unclassified email progress even after the newest page is settled.
  scanPages: while (
    scanned < MAX_MESSAGES_PER_SCAN &&
    claimed < MAX_MESSAGES_PER_SYNC &&
    pages < MAX_PAGES_PER_SCAN
  ) {
    const params = new URLSearchParams({
      labelIds: "INBOX",
      q: searchQuery,
      maxResults: String(MESSAGES_PER_PAGE),
    });
    if (pageToken) params.set("pageToken", pageToken);
    const list = await gmailFetch<MessageList>(
      orgId,
      connectionId,
      `/messages?${params.toString()}`
    );
    pages += 1;

    const messages = list.messages ?? [];
    const checkpointIndex = afterMessageId
      ? messages.findIndex((message) => message.id === afterMessageId)
      : -1;
    // If Gmail changed the page and the checkpoint disappeared, restart the
    // page. Classification claims are idempotent; restarting cannot skip mail.
    const startIndex = checkpointIndex >= 0 ? checkpointIndex + 1 : 0;
    afterMessageId = null;
    const intake = await partitionGmailMessageRefsByIntake({
      orgId,
      connectionId,
      messages: messages.slice(startIndex),
      policy,
      knownInbox: true,
    });
    const acceptedById = new Map(
      intake.accepted.map((message) => [message.id, message])
    );
    await range?.onMessages?.(intake.accepted);
    for (let index = startIndex; index < messages.length; index += 1) {
      const listedRef = messages[index];
      const ref = acceptedById.get(listedRef.id);
      scanned += 1;
      if (!ref) {
        skipped += 1;
      } else {
        try {
          labels ??= await ensureGmailCategoryLabels(orgId, connectionId);
          const result = await classifyGmailMessageRef({
            orgId,
            connectionId,
            message: ref,
            labels,
            policy,
          });
          if (result.outcome === "classified") {
            classified += 1;
            claimed += 1;
          } else if (result.outcome === "review") {
            review += 1;
            claimed += 1;
          } else if (result.outcome === "failed") {
            // An exhausted row is terminal and auditable; it must not poison
            // stale-history recovery forever. `failed` is reserved for a
            // retryable failure encountered by this sweep.
            skipped += 1;
          } else if (result.outcome === "pending") {
            // A concurrent worker owns this nonterminal claim. The recent sweep
            // may continue scanning, but stale-history recovery must not advance
            // its mailbox cursor until a redelivery observes terminal state.
            skipped += 1;
            retryCursor ??= {
              pageToken: pageToken ?? null,
              afterMessageId: index > 0 ? messages[index - 1].id : null,
            };
          } else {
            skipped += 1;
          }
        } catch {
          // classifyGmailMessageRef records the bounded error code and captures
          // observability before rethrowing. The recent sweep is best-effort per
          // message; push processing deliberately does not catch this path.
          claimed += 1;
          failed += 1;
          retryCursor ??= {
            pageToken: pageToken ?? null,
            afterMessageId: index > 0 ? messages[index - 1].id : null,
          };
        }
      }
      if (
        claimed >= MAX_MESSAGES_PER_SYNC ||
        scanned >= MAX_MESSAGES_PER_SCAN
      ) {
        nextCursor =
          retryCursor ??
          (index + 1 < messages.length
            ? { pageToken: pageToken ?? null, afterMessageId: listedRef.id }
            : list.nextPageToken
              ? { pageToken: list.nextPageToken, afterMessageId: null }
              : null);
        break scanPages;
      }
    }
    pageToken = list.nextPageToken;
    if (!pageToken) {
      nextCursor = retryCursor;
      break;
    }
    if (pages >= MAX_PAGES_PER_SCAN) {
      nextCursor = retryCursor ?? { pageToken, afterMessageId: null };
      break;
    }
  }

  await updateGmailSyncHealth(orgId, connectionId, failed);

  return {
    connectionId,
    scanned,
    classified,
    review,
    skipped,
    failed,
    hasMore: nextCursor !== null,
    nextCursor,
  };
}
