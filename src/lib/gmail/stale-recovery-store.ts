/**
 * Tenant-scoped durable state for expired Gmail history recovery.
 *
 * Provider pages are snapshotted before classification or Recon side effects.
 * Page progress and the GmailConnection cursor use compare-and-swap so a crash
 * can only repeat idempotent work, never skip it.
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";
import { GmailPushRetryableError } from "@/lib/gmail/push-errors";
import {
  GMAIL_CONNECTION_STATUSES,
  GMAIL_HISTORY_GAP_REVIEW_ERROR_CODE,
} from "@/lib/gmail/types";
import type { GmailMessageRef } from "@/lib/gmail/sync";

export const GMAIL_HISTORY_GAP_REVIEW_CODE =
  GMAIL_HISTORY_GAP_REVIEW_ERROR_CODE;
const MAX_RECOVERY_PAGE_MESSAGES = 50;
const RECOVERY_INTAKE_SNAPSHOT_VERSION = 1;

export interface GmailRecoveryIntakeRef extends GmailMessageRef {
  intakeAccepted: boolean;
}

export interface GmailRecoveryPageSnapshot {
  messages: GmailMessageRef[];
  intake:
    | {
        settingsVersion: number;
        messages: GmailRecoveryIntakeRef[];
      }
    | null;
}

export interface GmailHistoryRecoveryState {
  id: string;
  orgId: string;
  gmailConnectionId: string;
  sourceHistoryId: string | null;
  targetHistoryId: string;
  status: string;
  pageToken: string | null;
  nextPageToken: string | null;
  pageMessageRefs: string | null;
  pagesProcessed: number;
  messagesDiscovered: number;
  pageTokenRestarts: number;
  revision: number;
}

const RECOVERY_SELECT = {
  id: true,
  orgId: true,
  gmailConnectionId: true,
  sourceHistoryId: true,
  targetHistoryId: true,
  status: true,
  pageToken: true,
  nextPageToken: true,
  pageMessageRefs: true,
  pagesProcessed: true,
  messagesDiscovered: true,
  pageTokenRestarts: true,
  revision: true,
} as const;

function historyNumber(value: string): bigint {
  if (!/^[1-9]\d*$/.test(value)) {
    throw new GmailPushRetryableError(
      "Gmail recovery stored an invalid history ID",
      "malformed_history"
    );
  }
  return BigInt(value);
}

interface LockedGmailConnectionState {
  historyId: string | null;
  settingsVersion: number;
}

/**
 * Serialize a recovery decision with settings PATCH under READ COMMITTED.
 * A plain version read is insufficient: settings could commit between that
 * statement and the recovery checkpoint. FOR UPDATE makes either transaction
 * observe the other one's committed generation before it can advance state.
 */
async function lockActiveGmailConnection(
  tx: Prisma.TransactionClient,
  state: Pick<GmailHistoryRecoveryState, "gmailConnectionId" | "orgId">
): Promise<LockedGmailConnectionState | null> {
  const rows = await tx.$queryRaw<LockedGmailConnectionState[]>`
    SELECT "historyId", "settingsVersion"
    FROM "GmailConnection"
    WHERE id = ${state.gmailConnectionId}
      AND "orgId" = ${state.orgId}
      AND status = ${GMAIL_CONNECTION_STATUSES.ACTIVE}
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

export function parseRecoveryMessageRefs(
  serialized: string
): GmailMessageRef[] {
  return parseGmailRecoveryPageSnapshot(serialized).messages;
}

function parseMessageRef(value: unknown): GmailMessageRef {
  if (
    typeof value !== "object" ||
    value === null ||
    !("id" in value) ||
    !("threadId" in value) ||
    typeof value.id !== "string" ||
    typeof value.threadId !== "string" ||
    value.id.length < 1 ||
    value.id.length > 200 ||
    value.threadId.length < 1 ||
    value.threadId.length > 200
  ) {
    throw new Error("Gmail recovery page snapshot was malformed");
  }
  return { id: value.id, threadId: value.threadId };
}

function parseMessageRefs(parsed: unknown): GmailMessageRef[] {
  if (!Array.isArray(parsed) || parsed.length > MAX_RECOVERY_PAGE_MESSAGES) {
    throw new Error("Gmail recovery page snapshot had an invalid size");
  }
  const seen = new Set<string>();
  return parsed.map((value) => {
    const message = parseMessageRef(value);
    if (seen.has(message.id)) {
      throw new Error("Gmail recovery page snapshot duplicated a message");
    }
    seen.add(message.id);
    return message;
  });
}

export function parseGmailRecoveryPageSnapshot(
  serialized: string
): GmailRecoveryPageSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    throw new Error("Gmail recovery page snapshot was invalid JSON");
  }
  if (Array.isArray(parsed)) {
    return { messages: parseMessageRefs(parsed), intake: null };
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("version" in parsed) ||
    parsed.version !== RECOVERY_INTAKE_SNAPSHOT_VERSION ||
    !("settingsVersion" in parsed) ||
    !Number.isSafeInteger(parsed.settingsVersion) ||
    Number(parsed.settingsVersion) < 1 ||
    !("messages" in parsed) ||
    !Array.isArray(parsed.messages)
  ) {
    throw new Error("Gmail recovery page snapshot was malformed");
  }
  const messages = parseMessageRefs(parsed.messages);
  const intakeMessages = parsed.messages.map((value, index) => {
    if (
      typeof value !== "object" ||
      value === null ||
      !("intakeAccepted" in value) ||
      typeof value.intakeAccepted !== "boolean"
    ) {
      throw new Error("Gmail recovery intake snapshot was malformed");
    }
    return {
      ...messages[index]!,
      intakeAccepted: value.intakeAccepted,
    };
  });
  return {
    messages,
    intake: {
      settingsVersion: Number(parsed.settingsVersion),
      messages: intakeMessages,
    },
  };
}

export async function claimGmailHistoryRecovery(args: {
  orgId: string;
  connectionId: string;
  sourceHistoryId: string | null;
  targetHistoryId: string;
}): Promise<GmailHistoryRecoveryState> {
  return withOrg(args.orgId, async (tx) => {
    const connection = await tx.gmailConnection.findFirst({
      where: {
        id: args.connectionId,
        orgId: args.orgId,
        status: GMAIL_CONNECTION_STATUSES.ACTIVE,
      },
      select: { historyId: true },
    });
    if (!connection) throw new Error("Active Gmail connection not found");
    if (connection.historyId !== args.sourceHistoryId) {
      throw new GmailPushRetryableError(
        "Gmail history cursor changed before recovery claim",
        "cursor_conflict"
      );
    }

    await tx.gmailHistoryRecovery.createMany({
      data: {
        orgId: args.orgId,
        gmailConnectionId: args.connectionId,
        sourceHistoryId: args.sourceHistoryId,
        targetHistoryId: args.targetHistoryId,
        status: "Processing",
      },
      skipDuplicates: true,
    });
    const recovery = await tx.gmailHistoryRecovery.findFirst({
      where: {
        orgId: args.orgId,
        gmailConnectionId: args.connectionId,
        status: "Processing",
      },
      select: RECOVERY_SELECT,
    });
    if (!recovery) {
      throw new GmailPushRetryableError(
        "Gmail history recovery claim was lost",
        "cursor_conflict"
      );
    }
    if (recovery.sourceHistoryId !== connection.historyId) {
      throw new GmailPushRetryableError(
        "Gmail history recovery source cursor is stale",
        "cursor_conflict"
      );
    }
    return recovery;
  });
}

export async function snapshotGmailRecoveryPage(args: {
  state: GmailHistoryRecoveryState;
  messages: readonly GmailMessageRef[];
  nextPageToken: string | null;
}): Promise<GmailHistoryRecoveryState | null> {
  const serialized = JSON.stringify(args.messages);
  if (Buffer.byteLength(serialized, "utf8") > 100_000) {
    throw new Error("Gmail recovery page snapshot exceeded its storage bound");
  }
  if (
    args.nextPageToken !== null &&
    (args.nextPageToken.length < 1 || args.nextPageToken.length > 1_000)
  ) {
    throw new Error("Gmail recovery returned an invalid page token");
  }

  return withOrg(args.state.orgId, async (tx) => {
    const saved = await tx.gmailHistoryRecovery.updateMany({
      where: {
        id: args.state.id,
        orgId: args.state.orgId,
        status: "Processing",
        revision: args.state.revision,
        pageMessageRefs: null,
      },
      data: {
        pageMessageRefs: serialized,
        nextPageToken: args.nextPageToken,
        revision: { increment: 1 },
        lastErrorCode: null,
      },
    });
    if (saved.count !== 1) return null;
    return tx.gmailHistoryRecovery.findFirst({
      where: { id: args.state.id, orgId: args.state.orgId },
      select: RECOVERY_SELECT,
    });
  });
}

export async function saveGmailRecoveryIntakeSnapshot(args: {
  state: GmailHistoryRecoveryState;
  settingsVersion: number;
  messages: readonly GmailRecoveryIntakeRef[];
}): Promise<GmailHistoryRecoveryState | null> {
  if (
    !Number.isSafeInteger(args.settingsVersion) ||
    args.settingsVersion < 1 ||
    args.messages.length > MAX_RECOVERY_PAGE_MESSAGES
  ) {
    throw new Error("Gmail recovery intake snapshot was malformed");
  }
  const serialized = JSON.stringify({
    version: RECOVERY_INTAKE_SNAPSHOT_VERSION,
    settingsVersion: args.settingsVersion,
    messages: args.messages.map((message) => ({
      id: message.id,
      threadId: message.threadId,
      intakeAccepted: message.intakeAccepted,
    })),
  });
  if (Buffer.byteLength(serialized, "utf8") > 100_000) {
    throw new Error("Gmail recovery intake snapshot exceeded its storage bound");
  }

  return withOrg(args.state.orgId, async (tx) => {
    const connection = await lockActiveGmailConnection(tx, args.state);
    if (connection?.settingsVersion !== args.settingsVersion) return null;

    const saved = await tx.gmailHistoryRecovery.updateMany({
      where: {
        id: args.state.id,
        orgId: args.state.orgId,
        status: "Processing",
        revision: args.state.revision,
        pageMessageRefs: args.state.pageMessageRefs,
      },
      data: {
        pageMessageRefs: serialized,
        revision: { increment: 1 },
        lastErrorCode: null,
      },
    });
    if (saved.count !== 1) return null;
    return tx.gmailHistoryRecovery.findFirst({
      where: { id: args.state.id, orgId: args.state.orgId },
      select: RECOVERY_SELECT,
    });
  });
}

/**
 * Gmail page tokens are opaque and may be invalidated between invocations.
 * Restart the exhaustive scan at most once; classification/Recon ledgers make
 * replay idempotent, while the persisted budget prevents an endless reset
 * loop if the provider keeps rejecting fresh pagination.
 */
export async function resetGmailRecoveryPagination(
  state: GmailHistoryRecoveryState
): Promise<GmailHistoryRecoveryState | null> {
  if (
    !state.pageToken ||
    state.pageMessageRefs !== null ||
    state.pageTokenRestarts !== 0
  ) {
    return null;
  }
  return withOrg(state.orgId, async (tx) => {
    const reset = await tx.gmailHistoryRecovery.updateMany({
      where: {
        id: state.id,
        orgId: state.orgId,
        status: "Processing",
        revision: state.revision,
        pageToken: state.pageToken,
        pageMessageRefs: null,
        pageTokenRestarts: 0,
      },
      data: {
        pageToken: null,
        nextPageToken: null,
        pageMessageRefs: null,
        pagesProcessed: 0,
        messagesDiscovered: 0,
        pageTokenRestarts: 1,
        revision: { increment: 1 },
        lastErrorCode: "gmail_recovery_page_token_reset",
      },
    });
    if (reset.count !== 1) return null;
    return tx.gmailHistoryRecovery.findFirst({
      where: { id: state.id, orgId: state.orgId },
      select: RECOVERY_SELECT,
    });
  });
}

export async function checkpointGmailRecoveryPage(args: {
  state: GmailHistoryRecoveryState;
  messageCount: number;
  settingsVersion: number;
}): Promise<GmailHistoryRecoveryState | null> {
  if (!args.state.nextPageToken || !args.state.pageMessageRefs) {
    throw new Error("Only a non-final snapshotted recovery page is checkpointable");
  }
  return withOrg(args.state.orgId, async (tx) => {
    const connection = await lockActiveGmailConnection(tx, args.state);
    if (connection?.settingsVersion !== args.settingsVersion) {
      throw new GmailPushRetryableError(
        "Gmail intake settings changed during stale recovery",
        "stale_history_recovery_incomplete"
      );
    }
    const saved = await tx.gmailHistoryRecovery.updateMany({
      where: {
        id: args.state.id,
        orgId: args.state.orgId,
        status: "Processing",
        revision: args.state.revision,
        pageMessageRefs: args.state.pageMessageRefs,
      },
      data: {
        pageToken: args.state.nextPageToken,
        nextPageToken: null,
        pageMessageRefs: null,
        pagesProcessed: { increment: 1 },
        messagesDiscovered: { increment: args.messageCount },
        revision: { increment: 1 },
        lastErrorCode: null,
      },
    });
    if (saved.count !== 1) return null;
    return tx.gmailHistoryRecovery.findFirst({
      where: { id: args.state.id, orgId: args.state.orgId },
      select: RECOVERY_SELECT,
    });
  });
}

export async function completeGmailHistoryRecovery(args: {
  state: GmailHistoryRecoveryState;
  messageCount: number;
  settingsVersion: number;
}): Promise<{
  cursor: "advanced" | "already-current";
  pagesProcessed: number;
  messagesDiscovered: number;
}> {
  if (args.state.nextPageToken || !args.state.pageMessageRefs) {
    throw new Error("Only a final snapshotted recovery page is completable");
  }
  return withOrg(args.state.orgId, async (tx) => {
    const current = await lockActiveGmailConnection(tx, args.state);
    if (!current) throw new Error("Active Gmail connection not found");
    if (current.settingsVersion !== args.settingsVersion) {
      throw new GmailPushRetryableError(
        "Gmail intake settings changed during stale recovery",
        "stale_history_recovery_incomplete"
      );
    }

    const alreadyCurrent =
      current.historyId !== null &&
      historyNumber(current.historyId) >=
        historyNumber(args.state.targetHistoryId);
    if (
      !alreadyCurrent &&
      current.historyId !== args.state.sourceHistoryId
    ) {
      throw new GmailPushRetryableError(
        "Gmail history cursor changed during stale recovery",
        "cursor_conflict"
      );
    }

    if (!alreadyCurrent) {
      const advanced = await tx.gmailConnection.updateMany({
        where: {
          id: args.state.gmailConnectionId,
          orgId: args.state.orgId,
          status: GMAIL_CONNECTION_STATUSES.ACTIVE,
          historyId: current.historyId,
          settingsVersion: args.settingsVersion,
        },
        data: {
          historyId: args.state.targetHistoryId,
          lastSyncAt: new Date(),
          lastErrorCode: GMAIL_HISTORY_GAP_REVIEW_CODE,
          lastErrorAt: new Date(),
        },
      });
      if (advanced.count !== 1) {
        throw new GmailPushRetryableError(
          "Gmail history recovery cursor CAS was lost",
          "cursor_conflict"
        );
      }
    } else {
      await tx.gmailConnection.updateMany({
        where: {
          id: args.state.gmailConnectionId,
          orgId: args.state.orgId,
          status: GMAIL_CONNECTION_STATUSES.ACTIVE,
          settingsVersion: args.settingsVersion,
        },
        data: {
          lastSyncAt: new Date(),
          lastErrorCode: GMAIL_HISTORY_GAP_REVIEW_CODE,
          lastErrorAt: new Date(),
        },
      });
    }

    const completedAt = new Date();
    const completed = await tx.gmailHistoryRecovery.updateMany({
      where: {
        id: args.state.id,
        orgId: args.state.orgId,
        status: "Processing",
        revision: args.state.revision,
        pageMessageRefs: args.state.pageMessageRefs,
      },
      data: {
        status: "Review",
        pageToken: null,
        nextPageToken: null,
        pageMessageRefs: null,
        pagesProcessed: { increment: 1 },
        messagesDiscovered: { increment: args.messageCount },
        revision: { increment: 1 },
        lastErrorCode: GMAIL_HISTORY_GAP_REVIEW_CODE,
        completedAt,
      },
    });
    if (completed.count !== 1) {
      throw new GmailPushRetryableError(
        "Gmail history recovery completion CAS was lost",
        "cursor_conflict"
      );
    }

    return {
      cursor: alreadyCurrent ? "already-current" : "advanced",
      pagesProcessed: args.state.pagesProcessed + 1,
      messagesDiscovered:
        args.state.messagesDiscovered + args.messageCount,
    };
  });
}
