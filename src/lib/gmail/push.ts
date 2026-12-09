/**
 * Gmail Pub/Sub history-delta processor.
 *
 * Google push notifications contain only an email address and a mailbox
 * history ID. This module resolves that address without bypassing tenant RLS,
 * reads only messageAdded/INBOX deltas, reuses the idempotent classifier, and
 * advances the cursor only after every referenced message is terminal.
 */
import "server-only";
import { gmailFetch, GmailConnectionError } from "@/lib/gmail/client";
import {
  advanceGmailHistoryCursor,
  type GmailMessageRef,
} from "@/lib/gmail/sync";
import { processGmailMessageRefs } from "@/lib/gmail/push-message-processing";
import { GmailPushRetryableError } from "@/lib/gmail/push-errors";
import { resolveGmailPushConnection } from "@/lib/gmail/push-connection";
import { recoverGmailStaleHistory } from "@/lib/gmail/stale-recovery";
import {
  canStartGmailWork,
  GMAIL_API_READ_RESERVATION_MS,
} from "@/lib/gmail/work-deadline";
export { resolveGmailPushConnection } from "@/lib/gmail/push-connection";
export { GmailPushRetryableError } from "@/lib/gmail/push-errors";
export { MAX_GMAIL_CLASSIFICATIONS_PER_PUSH } from "@/lib/gmail/push-message-processing";

const HISTORY_PAGE_SIZE = 500;

export const MAX_GMAIL_HISTORY_PAGES_PER_PUSH = 20;
export const MAX_GMAIL_HISTORY_REFS_PER_PUSH = 500;

export interface GmailHistoryCatchUpConnection {
  orgId: string;
  connectionId: string;
  historyId: string | null;
}

interface GmailHistoryMessage {
  id?: string;
  threadId?: string;
  labelIds?: string[];
}

interface GmailHistoryRecord {
  id?: string;
  messagesAdded?: { message?: GmailHistoryMessage }[];
}

interface GmailHistoryPage {
  history?: GmailHistoryRecord[];
  nextPageToken?: string;
  historyId?: string;
}

interface GmailHistoryPrefix {
  refs: Map<string, GmailMessageRef>;
  checkpointHistoryId: string | null;
  pages: number;
  incomplete: boolean;
}

export interface GmailPushResult {
  status: "unmatched" | "noop" | "processed" | "recovered";
  orgId?: string;
  connectionId?: string;
  startHistoryId?: string | null;
  historyId: string;
  pages: number;
  refs: number;
  classified: number;
  review: number;
  skipped: number;
  failed: number;
}

function canonicalHistoryId(value: string): { raw: string; number: bigint } {
  const normalized = value.trim();
  if (!/^[1-9]\d*$/.test(normalized)) {
    throw new GmailPushRetryableError(
      "Gmail push contained an invalid history ID",
      "invalid_history_id"
    );
  }
  const number = BigInt(normalized);
  return { raw: number.toString(), number };
}

function isStaleHistoryError(error: unknown): boolean {
  return (
    error instanceof GmailConnectionError &&
    error.code === "google_error" &&
    /\(404\)/.test(error.message)
  );
}

function historyRecordRefs(
  record: GmailHistoryRecord
): Map<string, GmailMessageRef> {
  if (
    record.messagesAdded !== undefined &&
    !Array.isArray(record.messagesAdded)
  ) {
    throw new GmailPushRetryableError(
      "Gmail history contained invalid messageAdded data",
      "malformed_history"
    );
  }
  // There is deliberately no app-level cap on one authenticated Gmail history
  // record: it is the provider's indivisible cursor checkpoint. Once Gmail's
  // response fits in this request, downstream work is separately bounded to
  // chunked DB queries and three classification attempts per delivery.
  const refs = new Map<string, GmailMessageRef>();
  for (const added of record.messagesAdded ?? []) {
    const message = added?.message;
    if (!message?.id || !message.threadId) {
      throw new GmailPushRetryableError(
        "Gmail messageAdded history contained an incomplete reference",
        "malformed_history"
      );
    }
    if (
      message.labelIds !== undefined &&
      !Array.isArray(message.labelIds)
    ) {
      throw new GmailPushRetryableError(
        "Gmail messageAdded history contained invalid labels",
        "malformed_history"
      );
    }
    if (message.labelIds && !message.labelIds.includes("INBOX")) continue;

    const existing = refs.get(message.id);
    if (existing && existing.threadId !== message.threadId) {
      throw new GmailPushRetryableError(
        "Gmail history referenced one message in multiple threads",
        "malformed_history"
      );
    }
    refs.set(message.id, {
      id: message.id,
      threadId: message.threadId,
      ...(message.labelIds ? { labelIds: [...message.labelIds] } : {}),
    });
  }
  return refs;
}

/**
 * Read the largest bounded prefix whose final cursor is a complete history
 * record. Gmail documents history results as increasing by historyId, so a
 * non-increasing response is malformed and is never checkpointed.
 */
async function readGmailHistoryPrefix(args: {
  connection: GmailHistoryCatchUpConnection;
  targetHistoryId: { raw: string; number: bigint };
  deadlineAtMs?: number;
}): Promise<GmailHistoryPrefix> {
  const start = canonicalHistoryId(args.connection.historyId!);
  const refs = new Map<string, GmailMessageRef>();
  let checkpointHistoryId: string | null = null;
  let previousRecordId = start.number;
  let pageToken: string | undefined;
  let pages = 0;
  let incomplete = false;
  let finished = false;
  let includedRecords = 0;

  historyPages: while (pages < MAX_GMAIL_HISTORY_PAGES_PER_PUSH) {
    if (
      args.deadlineAtMs !== undefined &&
      !canStartGmailWork(
        args.deadlineAtMs,
        GMAIL_API_READ_RESERVATION_MS
      )
    ) {
      throw new GmailPushRetryableError(
        "Gmail push stopped before the route deadline",
        "deadline_reached"
      );
    }
    const params = new URLSearchParams({
      startHistoryId: start.raw,
      historyTypes: "messageAdded",
      labelId: "INBOX",
      maxResults: String(HISTORY_PAGE_SIZE),
    });
    if (pageToken) params.set("pageToken", pageToken);
    const page = await gmailFetch<GmailHistoryPage>(
      args.connection.orgId,
      args.connection.connectionId,
      `/history?${params.toString()}`
    );
    pages += 1;
    if (page.history !== undefined && !Array.isArray(page.history)) {
      throw new GmailPushRetryableError(
        "Gmail history response was malformed",
        "malformed_history"
      );
    }

    const records = page.history ?? [];
    for (let index = 0; index < records.length; index += 1) {
      const record = records[index];
      if (!record?.id) {
        throw new GmailPushRetryableError(
          "Gmail history contained a record with no ID",
          "malformed_history"
        );
      }
      const recordId = canonicalHistoryId(record.id);
      if (recordId.number <= previousRecordId) {
        throw new GmailPushRetryableError(
          "Gmail history records were not strictly increasing",
          "malformed_history"
        );
      }
      if (recordId.number > args.targetHistoryId.number) {
        finished = true;
        break historyPages;
      }

      const recordRefs = historyRecordRefs(record);
      for (const ref of recordRefs.values()) {
        const existing = refs.get(ref.id);
        if (existing && existing.threadId !== ref.threadId) {
          throw new GmailPushRetryableError(
            "Gmail history referenced one message in multiple threads",
            "malformed_history"
          );
        }
      }
      const additions = [...recordRefs.values()].filter(
        (ref) => !refs.has(ref.id)
      );
      const wouldExceedNormalBound =
        refs.size + additions.length > MAX_GMAIL_HISTORY_REFS_PER_PUSH;
      // A history record is the smallest safe cursor checkpoint. Even a large
      // first record must stay intact; durable classifications let redeliveries
      // drain it in bounded batches without skipping any referenced message.
      const allowFirstAtomicRecord = includedRecords === 0;
      if (wouldExceedNormalBound && !allowFirstAtomicRecord) {
        incomplete = true;
        break historyPages;
      }

      for (const ref of additions) refs.set(ref.id, ref);
      includedRecords += 1;
      checkpointHistoryId = recordId.raw;
      previousRecordId = recordId.number;

      if (
        wouldExceedNormalBound &&
        (index + 1 < records.length || Boolean(page.nextPageToken))
      ) {
        incomplete = true;
        break historyPages;
      }
    }

    if (!page.nextPageToken) {
      finished = true;
      break;
    }
    pageToken = page.nextPageToken;
  }

  if (!finished && !incomplete) incomplete = Boolean(pageToken);
  return { refs, checkpointHistoryId, pages, incomplete };
}

async function advanceProcessedCursor(args: {
  connection: GmailHistoryCatchUpConnection;
  nextHistoryId: string;
}): Promise<"advanced" | "already-current"> {
  const advanced = await advanceGmailHistoryCursor({
    orgId: args.connection.orgId,
    connectionId: args.connection.connectionId,
    expectedHistoryId: args.connection.historyId,
    nextHistoryId: args.nextHistoryId,
  });
  if (advanced === "conflict") {
    throw new GmailPushRetryableError(
      "Gmail history cursor changed while processing",
      "cursor_conflict"
    );
  }
  return advanced;
}

/**
 * Process one decoded Gmail Pub/Sub notification.
 *
 * Throwing is intentional for retryable work: the webhook must return non-2xx
 * so Pub/Sub redelivers. Only unmatched, stale/duplicate, fully terminal, and
 * safely recovered notifications return normally.
 */
export async function processGmailPushNotification(
  emailAddress: string,
  notificationHistoryId: string,
  options: { deadlineAtMs?: number } = {}
): Promise<GmailPushResult> {
  const target = canonicalHistoryId(notificationHistoryId);
  const connection = await resolveGmailPushConnection(emailAddress);
  if (!connection) {
    return {
      status: "unmatched",
      historyId: target.raw,
      pages: 0,
      refs: 0,
      classified: 0,
      review: 0,
      skipped: 0,
      failed: 0,
    };
  }

  return processResolvedGmailHistory(connection, target, options);
}

/**
 * Recover a delayed or dropped Pub/Sub delivery using a provider-supplied
 * mailbox history target. Scheduled maintenance calls this with an
 * RLS-resolved active connection and either users.watch.historyId or the
 * current users.getProfile.historyId.
 *
 * This deliberately shares the push processor rather than running a recent
 * message sweep: history.list is lossless within Gmail's retained history
 * window, and the cursor remains behind until classification and the recon
 * bridge have both reached a terminal outcome.
 */
export async function processGmailHistoryCatchUp(
  connection: GmailHistoryCatchUpConnection,
  targetHistoryId: string,
  options: { deadlineAtMs?: number } = {}
): Promise<GmailPushResult> {
  const target = canonicalHistoryId(targetHistoryId);
  return processResolvedGmailHistory(connection, target, options);
}

async function processResolvedGmailHistory(
  connection: GmailHistoryCatchUpConnection,
  target: { raw: string; number: bigint },
  options: { deadlineAtMs?: number }
): Promise<GmailPushResult> {
  if (!connection.historyId) {
    return recoverGmailStaleHistory({
      orgId: connection.orgId,
      connectionId: connection.connectionId,
      sourceHistoryId: null,
      targetHistoryId: target.raw,
      ...(options.deadlineAtMs !== undefined
        ? { deadlineAtMs: options.deadlineAtMs }
        : {}),
    });
  }
  const start = canonicalHistoryId(connection.historyId);
  if (target.number <= start.number) {
    return {
      status: "noop",
      orgId: connection.orgId,
      connectionId: connection.connectionId,
      startHistoryId: connection.historyId,
      historyId: target.raw,
      pages: 0,
      refs: 0,
      classified: 0,
      review: 0,
      skipped: 0,
      failed: 0,
    };
  }

  let history: GmailHistoryPrefix;
  try {
    history = await readGmailHistoryPrefix({
      connection,
      targetHistoryId: target,
      ...(options.deadlineAtMs !== undefined
        ? { deadlineAtMs: options.deadlineAtMs }
        : {}),
    });
  } catch (error) {
    if (isStaleHistoryError(error)) {
      return recoverGmailStaleHistory({
        orgId: connection.orgId,
        connectionId: connection.connectionId,
        sourceHistoryId: connection.historyId,
        targetHistoryId: target.raw,
        ...(options.deadlineAtMs !== undefined
          ? { deadlineAtMs: options.deadlineAtMs }
          : {}),
      });
    }
    throw error;
  }

  const refs = history.refs;
  const messages = [...refs.values()];
  const processing = await processGmailMessageRefs({
    orgId: connection.orgId,
    connectionId: connection.connectionId,
    historyId: target.raw,
    messages,
    // readGmailHistoryPrefix constrains history.list with labelId=INBOX.
    knownInbox: true,
    ...(options.deadlineAtMs !== undefined
      ? { deadlineAtMs: options.deadlineAtMs }
      : {}),
  });

  const nextHistoryId = history.incomplete
    ? history.checkpointHistoryId
    : target.raw;
  if (!nextHistoryId) {
    return recoverGmailStaleHistory({
      orgId: connection.orgId,
      connectionId: connection.connectionId,
      sourceHistoryId: connection.historyId,
      targetHistoryId: target.raw,
      ...(options.deadlineAtMs !== undefined
        ? { deadlineAtMs: options.deadlineAtMs }
        : {}),
    });
  }
  const advanced = await advanceProcessedCursor({
    connection,
    nextHistoryId,
  });
  if (history.incomplete) {
    throw new GmailPushRetryableError(
      "Gmail history prefix completed; redelivery must drain the remainder",
      "history_window_progressed"
    );
  }
  return {
    status: advanced === "already-current" ? "noop" : "processed",
    orgId: connection.orgId,
    connectionId: connection.connectionId,
    startHistoryId: connection.historyId,
    historyId: target.raw,
    pages: history.pages,
    refs: refs.size,
    ...processing,
  };
}
