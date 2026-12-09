/**
 * Resumable recovery for an expired Gmail history cursor.
 *
 * Gmail cannot replay an expired history window. We therefore enumerate the
 * entire current INBOX without a date filter, snapshot each provider page,
 * and checkpoint only after classification and Recon are terminal. Completion
 * advances the cursor but remains an explicit Review/degraded-health audit:
 * messages deleted or removed from INBOX during the gap are unreconstructable.
 */
import "server-only";
import { gmailFetch } from "@/lib/gmail/client";
import { GmailConnectionError } from "@/lib/gmail/client-error";
import {
  partitionGmailMessageRefsByIntake,
  readGmailIntakePolicySnapshot,
  type GmailIntakePolicySnapshot,
} from "@/lib/gmail/intake-policy";
import type { GmailIntakePolicy } from "@/lib/gmail/intake-policy-shared";
import { processGmailMessageRefs } from "@/lib/gmail/push-message-processing";
import { GmailPushRetryableError } from "@/lib/gmail/push-errors";
import {
  checkpointGmailRecoveryPage,
  claimGmailHistoryRecovery,
  completeGmailHistoryRecovery,
  parseGmailRecoveryPageSnapshot,
  resetGmailRecoveryPagination,
  saveGmailRecoveryIntakeSnapshot,
  snapshotGmailRecoveryPage,
  type GmailHistoryRecoveryState,
  type GmailRecoveryIntakeRef,
} from "@/lib/gmail/stale-recovery-store";
import type { GmailMessageRef } from "@/lib/gmail/sync";
import {
  canStartGmailWork,
  GMAIL_API_READ_RESERVATION_MS,
} from "@/lib/gmail/work-deadline";

export const GMAIL_STALE_RECOVERY_PAGE_SIZE = 50;

interface GmailMessageListPage {
  messages?: { id?: unknown; threadId?: unknown }[];
  nextPageToken?: unknown;
}

export interface GmailStaleRecoveryResult {
  status: "noop" | "recovered";
  orgId: string;
  connectionId: string;
  startHistoryId: string | null;
  historyId: string;
  pages: number;
  refs: number;
  classified: number;
  review: number;
  skipped: number;
  failed: number;
}

function historyNumber(value: string): bigint {
  if (!/^[1-9]\d*$/.test(value)) {
    throw new GmailPushRetryableError(
      "Gmail recovery contained an invalid history ID",
      "invalid_history_id"
    );
  }
  return BigInt(value);
}

function parseMessageListPage(page: GmailMessageListPage): {
  messages: GmailMessageRef[];
  nextPageToken: string | null;
} {
  if (
    page.messages !== undefined &&
    (!Array.isArray(page.messages) ||
      page.messages.length > GMAIL_STALE_RECOVERY_PAGE_SIZE)
  ) {
    throw new GmailPushRetryableError(
      "Gmail recovery message list was malformed",
      "malformed_history"
    );
  }
  if (
    page.nextPageToken !== undefined &&
    (typeof page.nextPageToken !== "string" ||
      page.nextPageToken.length < 1 ||
      page.nextPageToken.length > 1_000)
  ) {
    throw new GmailPushRetryableError(
      "Gmail recovery page token was malformed",
      "malformed_history"
    );
  }

  const messages = new Map<string, GmailMessageRef>();
  for (const message of page.messages ?? []) {
    if (
      typeof message.id !== "string" ||
      typeof message.threadId !== "string" ||
      message.id.length < 1 ||
      message.id.length > 200 ||
      message.threadId.length < 1 ||
      message.threadId.length > 200
    ) {
      throw new GmailPushRetryableError(
        "Gmail recovery returned an incomplete message reference",
        "malformed_history"
      );
    }
    const existing = messages.get(message.id);
    if (existing && existing.threadId !== message.threadId) {
      throw new GmailPushRetryableError(
        "Gmail recovery returned one message in multiple threads",
        "malformed_history"
      );
    }
    messages.set(message.id, {
      id: message.id,
      threadId: message.threadId,
    });
  }
  return {
    messages: [...messages.values()],
    nextPageToken:
      typeof page.nextPageToken === "string" ? page.nextPageToken : null,
  };
}

async function loadOrSnapshotPage(
  initial: GmailHistoryRecoveryState,
  deadlineAtMs?: number
): Promise<{
  state: GmailHistoryRecoveryState;
  messages: GmailMessageRef[];
  intake: {
    settingsVersion: number;
    messages: GmailRecoveryIntakeRef[];
  } | null;
}> {
  if (initial.pageMessageRefs) {
    const snapshot = parseGmailRecoveryPageSnapshot(initial.pageMessageRefs);
    return {
      state: initial,
      messages: snapshot.messages,
      intake: snapshot.intake,
    };
  }

  const params = new URLSearchParams({
    labelIds: "INBOX",
    maxResults: String(GMAIL_STALE_RECOVERY_PAGE_SIZE),
  });
  if (initial.pageToken) params.set("pageToken", initial.pageToken);
  if (
    deadlineAtMs !== undefined &&
    !canStartGmailWork(deadlineAtMs, GMAIL_API_READ_RESERVATION_MS)
  ) {
    throw new GmailPushRetryableError(
      "Gmail recovery stopped before the route deadline",
      "deadline_reached"
    );
  }
  let response: GmailMessageListPage;
  try {
    response = await gmailFetch<GmailMessageListPage>(
      initial.orgId,
      initial.gmailConnectionId,
      `/messages?${params.toString()}`
    );
  } catch (error) {
    const invalidStoredPageToken =
      initial.pageToken !== null &&
      initial.pageTokenRestarts === 0 &&
      error instanceof GmailConnectionError &&
      error.requestStage === "response" &&
      error.providerHttpStatus === 400;
    if (!invalidStoredPageToken) throw error;

    const reset = await resetGmailRecoveryPagination(initial);
    if (!reset) {
      throw new GmailPushRetryableError(
        "Another delivery changed Gmail recovery progress",
        "cursor_conflict"
      );
    }
    throw new GmailPushRetryableError(
      "Gmail invalidated a recovery page token; the exhaustive scan restarted",
      "stale_history_recovery_incomplete"
    );
  }
  const page = parseMessageListPage(response);
  if (
    page.nextPageToken !== null &&
    page.nextPageToken === initial.pageToken
  ) {
    throw new GmailPushRetryableError(
      "Gmail recovery pagination did not advance",
      "malformed_history"
    );
  }
  const snapshotted = await snapshotGmailRecoveryPage({
    state: initial,
    messages: page.messages,
    nextPageToken: page.nextPageToken,
  });
  if (!snapshotted) {
    throw new GmailPushRetryableError(
      "Another delivery changed Gmail recovery progress",
      "cursor_conflict"
    );
  }
  return { state: snapshotted, messages: page.messages, intake: null };
}

function syntheticIntakeLabels(
  accepted: boolean,
  policy: GmailIntakePolicy
): string[] {
  if (policy.mode === "AllExcept") {
    if (accepted) return ["INBOX"];
    const blocked = policy.labelIds[0];
    if (!blocked) {
      throw new Error("Gmail recovery intake snapshot contradicted its policy");
    }
    return ["INBOX", blocked];
  }
  if (!accepted) return ["INBOX"];
  const allowed = policy.labelIds[0];
  if (!allowed) {
    throw new Error("Gmail recovery intake snapshot contradicted its policy");
  }
  return ["INBOX", allowed];
}

function materializeIntakeSnapshot(
  messages: readonly GmailRecoveryIntakeRef[],
  policy: GmailIntakePolicy
): GmailMessageRef[] {
  return messages.map((message) => ({
    id: message.id,
    threadId: message.threadId,
    labelIds: syntheticIntakeLabels(message.intakeAccepted, policy),
  }));
}

async function hydrateRecoveryIntake(args: {
  state: GmailHistoryRecoveryState;
  messages: readonly GmailMessageRef[];
  intake: {
    settingsVersion: number;
    messages: GmailRecoveryIntakeRef[];
  } | null;
}): Promise<{
  state: GmailHistoryRecoveryState;
  messages: GmailMessageRef[];
  policy: GmailIntakePolicySnapshot;
}> {
  const policy = await readGmailIntakePolicySnapshot(
    args.state.orgId,
    args.state.gmailConnectionId
  );
  if (args.intake?.settingsVersion === policy.settingsVersion) {
    return {
      state: args.state,
      messages: materializeIntakeSnapshot(
        args.intake.messages,
        policy.policy
      ),
      policy,
    };
  }

  const refs = args.messages.map(({ id, threadId }) => ({ id, threadId }));
  const partition = await partitionGmailMessageRefsByIntake({
    orgId: args.state.orgId,
    connectionId: args.state.gmailConnectionId,
    messages: refs,
    policy: policy.policy,
    knownInbox: true,
  });
  const acceptedIds = new Set(
    partition.accepted.map((message) => message.id)
  );
  const intakeMessages = refs.map((message) => ({
    ...message,
    intakeAccepted: acceptedIds.has(message.id),
  }));
  const saved = await saveGmailRecoveryIntakeSnapshot({
    state: args.state,
    settingsVersion: policy.settingsVersion,
    messages: intakeMessages,
  });
  if (!saved) {
    throw new GmailPushRetryableError(
      "Gmail recovery intake snapshot changed before it was saved",
      "stale_history_recovery_incomplete"
    );
  }
  return {
    state: saved,
    messages: materializeIntakeSnapshot(intakeMessages, policy.policy),
    policy,
  };
}

export async function recoverGmailStaleHistory(args: {
  orgId: string;
  connectionId: string;
  sourceHistoryId: string | null;
  targetHistoryId: string;
  deadlineAtMs?: number;
}): Promise<GmailStaleRecoveryResult> {
  const recovery = await claimGmailHistoryRecovery(args);
  const page = await loadOrSnapshotPage(recovery, args.deadlineAtMs);
  const {
    state,
    messages,
    policy: intakePolicy,
  } = await hydrateRecoveryIntake(page);
  const processing = await processGmailMessageRefs({
    orgId: state.orgId,
    connectionId: state.gmailConnectionId,
    historyId: state.targetHistoryId,
    messages,
    // loadOrSnapshotPage enumerates only messages.list(labelIds=INBOX).
    knownInbox: true,
    ...(args.deadlineAtMs !== undefined
      ? { deadlineAtMs: args.deadlineAtMs }
      : {}),
  });

  if (state.nextPageToken) {
    const checkpointed = await checkpointGmailRecoveryPage({
      state,
      messageCount: messages.length,
      settingsVersion: intakePolicy.settingsVersion,
    });
    if (!checkpointed) {
      throw new GmailPushRetryableError(
        "Another delivery checkpointed Gmail recovery progress",
        "cursor_conflict"
      );
    }
    throw new GmailPushRetryableError(
      "Gmail stale-history recovery checkpointed one complete page",
      "stale_history_recovery_incomplete"
    );
  }

  const completed = await completeGmailHistoryRecovery({
    state,
    messageCount: messages.length,
    settingsVersion: intakePolicy.settingsVersion,
  });

  // A newer notification may arrive while an older recovery is running. The
  // completed exhaustive scan establishes only its original target. Retry the
  // newer notification so history.list processes the remaining exact delta.
  if (historyNumber(args.targetHistoryId) > historyNumber(state.targetHistoryId)) {
    throw new GmailPushRetryableError(
      "Gmail recovery completed an older target; retry the remaining delta",
      "history_window_progressed"
    );
  }

  return {
    status: completed.cursor === "already-current" ? "noop" : "recovered",
    orgId: state.orgId,
    connectionId: state.gmailConnectionId,
    startHistoryId: state.sourceHistoryId,
    historyId: state.targetHistoryId,
    pages: completed.pagesProcessed,
    refs: completed.messagesDiscovered,
    ...processing,
  };
}
