/**
 * Official Gmail push -> reconciliation-agent bridge.
 *
 * The push resolver has already selected an exact org-owned GmailConnection.
 * This module fetches each referenced message through that connection's OAuth
 * token, then reuses the existing collection-first recon intake. A durable
 * per-message ledger makes Pub/Sub redelivery safe and keeps the Gmail history
 * cursor behind every message until recon processing is terminal.
 *
 * Postgres stores provider identifiers and outcomes only. The raw body remains
 * in Gmail; when recon decides a message is payment evidence, its existing
 * provenance path may archive the original MIME bytes in object storage.
 */
import "server-only";
import { withOrg } from "@/lib/with-org";
import { gmailFetch } from "@/lib/gmail/client";
import type { Prisma } from "@prisma/client";
import {
  RECON_NEEDS_REVIEW_ACTION,
  RECON_SOURCE_AGENT,
  RECON_MESSAGE_SOURCE_TYPE,
} from "@/lib/recon-agent/constants";
import { partitionGmailMessageRefsByIntake } from "@/lib/gmail/intake-policy";
import {
  RECON_AI_TIME_BUDGET_MS,
  RECON_DOCUMENT_ATTACHMENTS_PER_RUN,
  type ReconAiTimeBudget,
} from "@/lib/recon-agent/document-media";
import {
  canStartGmailWork,
  gmailWorkRemainingMs,
  GMAIL_RECON_NON_AI_RESERVATION_MS,
} from "@/lib/gmail/work-deadline";
import {
  canonicalGmailHistoryId,
  decodeGmailRawMessage,
  GmailReconBridgeRetryableError,
  gmailReconErrorCode,
  isStringArray,
  type GmailRawMessage,
  type GmailReconMessageRef,
} from "@/lib/gmail/recon-bridge-contract";
export {
  GmailReconBridgeRetryableError,
  MAX_GMAIL_RECON_RAW_MESSAGE_BYTES,
  MAX_GMAIL_RECON_RAW_MESSAGE_ENCODED_CHARS,
  type GmailReconMessageRef,
} from "@/lib/gmail/recon-bridge-contract";
import { upsertInboxItem } from "@/lib/inbox/producers";
import { inboxDedupeKey } from "@/lib/inbox/contract";
import { inboxProposalHash } from "@/lib/inbox/fingerprint";

const LOOKUP_CHUNK_SIZE = 500;
const PROCESSING_STALE_MS = 10 * 60_000;
const MAX_ATTEMPTS = 3;
const MAX_MESSAGES_PER_DELIVERY = 3;
type TerminalStatus = "Processed" | "Skipped" | "Review";
type Claim =
  | { kind: "claimed"; id: string; attempts: number }
  | { kind: "terminal"; status: TerminalStatus }
  | { kind: "pending" }
  | { kind: "fallback"; id: string; attempts: number };


async function claimMessage(args: {
  orgId: string;
  connectionId: string;
  message: GmailReconMessageRef;
  historyId: string;
}): Promise<Claim> {
  return withOrg(args.orgId, async (tx) => {
    const existing = await tx.gmailReconIngestion.findFirst({
      where: {
        orgId: args.orgId,
        gmailConnectionId: args.connectionId,
        gmailMessageId: args.message.id,
      },
      select: {
        id: true,
        gmailThreadId: true,
        status: true,
        attempts: true,
        updatedAt: true,
      },
    });
    if (existing) {
      if (existing.gmailThreadId !== args.message.threadId) {
        throw new GmailReconBridgeRetryableError(
          "Gmail recon ledger disagreed with the history thread",
          "thread_mismatch"
        );
      }
      if (
        existing.status === "Processed" ||
        existing.status === "Skipped" ||
        existing.status === "Review"
      ) {
        return {
          kind: "terminal",
          status: existing.status as TerminalStatus,
        };
      }
      const stale =
        existing.updatedAt.getTime() <= Date.now() - PROCESSING_STALE_MS;
      if (existing.status === "Processing" && !stale) {
        return { kind: "pending" };
      }
      if (existing.attempts >= MAX_ATTEMPTS) {
        return {
          kind: "fallback",
          id: existing.id,
          attempts: existing.attempts,
        };
      }
      const claimed = await tx.gmailReconIngestion.updateMany({
        where: {
          id: existing.id,
          orgId: args.orgId,
          status: existing.status,
          attempts: existing.attempts,
        },
        data: {
          status: "Processing",
          attempts: { increment: 1 },
          gmailHistoryId: args.historyId,
          lastErrorCode: null,
          processedAt: null,
        },
      });
      return claimed.count === 1
        ? {
            kind: "claimed",
            id: existing.id,
            attempts: existing.attempts + 1,
          }
        : { kind: "pending" };
    }

    const created = await tx.gmailReconIngestion.createMany({
      data: {
        orgId: args.orgId,
        gmailConnectionId: args.connectionId,
        gmailMessageId: args.message.id,
        gmailThreadId: args.message.threadId,
        gmailHistoryId: args.historyId,
        status: "Processing",
        attempts: 1,
      },
      skipDuplicates: true,
    });
    if (created.count !== 1) return { kind: "pending" };
    const row = await tx.gmailReconIngestion.findFirst({
      where: {
        orgId: args.orgId,
        gmailConnectionId: args.connectionId,
        gmailMessageId: args.message.id,
      },
      select: { id: true },
    });
    return row
      ? { kind: "claimed", id: row.id, attempts: 1 }
      : { kind: "pending" };
  });
}

async function settleMessage(args: {
  orgId: string;
  id: string;
  attempts: number;
  status: Exclude<TerminalStatus, "Review">;
}): Promise<void> {
  const settled = await withOrg(args.orgId, (tx) =>
    tx.gmailReconIngestion.updateMany({
      where: { id: args.id, orgId: args.orgId, status: "Processing", attempts: args.attempts },
      data: { status: args.status, processedAt: new Date(), lastErrorCode: null },
    })
  );
  if (settled.count !== 1) {
    throw new GmailReconBridgeRetryableError("Gmail recon claim was lost before settlement", "claim_lost");
  }
}

async function failMessage(args: {
  orgId: string;
  id: string;
  attempts: number;
  error: unknown;
}): Promise<void> {
  await withOrg(args.orgId, (tx) =>
    tx.gmailReconIngestion.updateMany({
      where: { id: args.id, orgId: args.orgId, status: "Processing", attempts: args.attempts },
      data: { status: "Failed", processedAt: null, lastErrorCode: gmailReconErrorCode(args.error) },
    })
  );
}

function stableEntityId(connectionId: string, messageId: string): string {
  return `gmail:${connectionId}:${messageId}`.slice(0, 190);
}

async function surfaceExhaustedMessage(args: {
  orgId: string;
  connectionId: string;
  message: GmailReconMessageRef;
  historyId: string;
  ledgerId: string;
  attempts: number;
}): Promise<void> {
  const entityId = stableEntityId(args.connectionId, args.message.id);
  const now = new Date(); // frozen instant for the projection write below
  const dedupeKey = inboxDedupeKey.reconNeedsReview(entityId);
  await withOrg(args.orgId, async (tx) => {
    // R11: ONE producer call replaces the AgentAction create + projection
    // dual-write. The savepoint and the P2002-as-"already carded" branch live
    // inside `upsertInboxItem` now; the pre-read stays because it is what stops
    // a re-delivered message from doing needless work, not because it is a
    // guard (the partial unique is the guard).
    //
    // The legacy pre-read deliberately looked for a card in ANY status — a
    // message already reviewed once must not be re-carded. `upsertInboxItem`
    // preserves that: a Resolved sibling does not hold the dedupe slot, so a
    // genuinely re-exhausted message re-cards with `reopenedCount` incremented,
    // which is the honest record of "this happened again" rather than silence.
    const existing = await tx.inboxItem.findFirst({
      where: {
        orgId: args.orgId,
        sourceAgent: RECON_SOURCE_AGENT,
        dedupeKey,
        state: { not: "Resolved" }, // prisma-not-ok: InboxItem.state is NOT NULL
      },
      select: { id: true },
    });
    if (!existing) {
      const payload = {
        source: "gmail-oauth-push",
        gmailConnectionId: args.connectionId,
        gmailMessageId: args.message.id,
        gmailThreadId: args.message.threadId,
        gmailHistoryId: args.historyId,
      };
      await upsertInboxItem(tx, args.orgId, now, {
        sourceAgent: RECON_SOURCE_AGENT,
        dedupeKey,
        // "GmailMessage" vs an archived "Document" was a sweep-visibility
        // difference only; on the spine both are the same SOURCE TYPE, and the
        // entityType below preserves the distinction for a reader.
        sourceType: RECON_MESSAGE_SOURCE_TYPE,
        sourceId: entityId,
        kind: RECON_NEEDS_REVIEW_ACTION,
        reason:
          "A Gmail message could not be automatically inspected after repeated attempts. Review it in the connected Gmail inbox; no payment was booked.",
        entityType: "GmailMessage",
        entityId,
        proposedArgs: payload as Prisma.InputJsonValue,
        proposalHash: inboxProposalHash(payload),
        sourceFingerprint: `v1:${entityId}`,
      });
    }

    const terminal = await tx.gmailReconIngestion.updateMany({
      where: {
        id: args.ledgerId,
        orgId: args.orgId,
        attempts: args.attempts,
        status: { in: ["Failed", "Processing"] },
      },
      data: {
        status: "Review",
        processedAt: new Date(),
        lastErrorCode: "attempts_exhausted",
      },
    });
    if (terminal.count !== 1) {
      const winner = await tx.gmailReconIngestion.findFirst({
        where: { id: args.ledgerId, orgId: args.orgId },
        select: { status: true },
      });
      if (
        winner?.status !== "Processed" &&
        winner?.status !== "Skipped" &&
        winner?.status !== "Review"
      ) {
        throw new GmailReconBridgeRetryableError(
          "Gmail recon fallback lost its ledger claim",
          "claim_lost"
        );
      }
    }
  });
}

async function processClaimedMessage(args: {
  orgId: string;
  connectionId: string;
  message: GmailReconMessageRef;
  historyId: string;
  ledgerId: string;
  attempts: number;
  aiTimeBudget: ReconAiTimeBudget;
  documentReadBudget: { remaining: number };
}): Promise<TerminalStatus> {
  try {
    const [
      { buildAllowlist, processGmailMessage },
      { getReconNoiseSenders },
    ] = await Promise.all([
      import("@/lib/recon-agent/gmail-message-intake"),
      import("@/lib/recon-agent/config"),
    ]);
    const noiseSenders = await getReconNoiseSenders(args.orgId);
    const response = await gmailFetch<GmailRawMessage>(
      args.orgId,
      args.connectionId,
      `/messages/${encodeURIComponent(args.message.id)}?format=raw&fields=id%2CthreadId%2ClabelIds%2Craw`
    );
    const raw = decodeGmailRawMessage(response, args.message);
    if (!isStringArray(response.labelIds)) {
      throw new Error("Gmail raw message omitted its current labels");
    }
    const accepted = (
      await partitionGmailMessageRefsByIntake({
        orgId: args.orgId, connectionId: args.connectionId,
        messages: [{ ...args.message, labelIds: response.labelIds }],
      })
    ).accepted.length > 0;
    if (!accepted) {
      await settleMessage({
        orgId: args.orgId, id: args.ledgerId,
        attempts: args.attempts, status: "Skipped",
      });
      return "Skipped";
    }
    const outcome = await processGmailMessage(
      args.orgId,
      raw,
      buildAllowlist(),
      noiseSenders,
      args.documentReadBudget,
      new Date(),
      stableEntityId(args.connectionId, args.message.id),
      {
        agentFailureMode: "throw",
        aiTimeBudget: args.aiTimeBudget,
        gmailSource: {
          connectionId: args.connectionId,
          messageId: args.message.id,
          threadId: args.message.threadId,
        },
      }
    );
    const status = outcome.tier === "skip" ? "Skipped" : "Processed";
    await settleMessage({
      orgId: args.orgId,
      id: args.ledgerId,
      attempts: args.attempts,
      status,
    });
    return status;
  } catch (error) {
    await failMessage({
      orgId: args.orgId,
      id: args.ledgerId,
      attempts: args.attempts,
      error,
    });
    if (args.attempts >= MAX_ATTEMPTS) {
      await surfaceExhaustedMessage({
        orgId: args.orgId,
        connectionId: args.connectionId,
        message: args.message,
        historyId: args.historyId,
        ledgerId: args.ledgerId,
        attempts: args.attempts,
      });
      return "Review";
    }
    throw new GmailReconBridgeRetryableError(
      "Gmail message could not be routed to reconciliation",
      "processing_failed"
    );
  }
}

async function readProgress(args: {
  orgId: string;
  connectionId: string;
  messages: readonly GmailReconMessageRef[];
}): Promise<{
  terminalIds: Set<string>;
  pendingIds: Set<string>;
  actionable: GmailReconMessageRef[];
}> {
  const terminalIds = new Set<string>();
  const pendingIds = new Set<string>();
  const rowByMessageId = new Map<
    string,
    {
      gmailThreadId: string;
      status: string;
      attempts: number;
      updatedAt: Date;
    }
  >();
  if (args.messages.length === 0) {
    return { terminalIds, pendingIds, actionable: [] };
  }

  await withOrg(args.orgId, async (tx) => {
    for (
      let offset = 0;
      offset < args.messages.length;
      offset += LOOKUP_CHUNK_SIZE
    ) {
      const messageIds = args.messages
        .slice(offset, offset + LOOKUP_CHUNK_SIZE)
        .map((message) => message.id);
      const rows = await tx.gmailReconIngestion.findMany({
        where: {
          orgId: args.orgId,
          gmailConnectionId: args.connectionId,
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
      for (const row of rows) rowByMessageId.set(row.gmailMessageId, row);
    }
  });

  const staleBefore = Date.now() - PROCESSING_STALE_MS;
  const actionable: GmailReconMessageRef[] = [];
  for (const message of args.messages) {
    const row = rowByMessageId.get(message.id);
    if (!row) {
      actionable.push(message);
      continue;
    }
    if (row.gmailThreadId !== message.threadId) {
      throw new GmailReconBridgeRetryableError(
        "Gmail recon ledger disagreed with the history thread",
        "thread_mismatch"
      );
    }
    if (
      row.status === "Processed" ||
      row.status === "Skipped" ||
      row.status === "Review"
    ) {
      terminalIds.add(message.id);
    } else if (
      row.status === "Processing" &&
      row.updatedAt.getTime() > staleBefore
    ) {
      pendingIds.add(message.id);
    } else {
      actionable.push(message);
    }
  }
  return { terminalIds, pendingIds, actionable };
}

/**
 * Drain a bounded portion of one authenticated Gmail history prefix into Recon.
 * Throwing keeps Pub/Sub from acknowledging and therefore keeps the Gmail
 * history cursor from advancing until every message is terminal.
 */
export async function drainGmailReconBridge(args: {
  orgId: string;
  connectionId: string;
  historyId: string;
  messages: readonly GmailReconMessageRef[];
  deadlineAtMs?: number;
}): Promise<void> {
  const historyId = canonicalGmailHistoryId(args.historyId);
  // Defense in depth: re-read the durable policy immediately before any Recon
  // claim/raw fetch. A manager may narrow intake after classification began.
  const intake = await partitionGmailMessageRefsByIntake({
    orgId: args.orgId,
    connectionId: args.connectionId,
    messages: args.messages,
  });
  const progress = await readProgress({
    orgId: args.orgId,
    connectionId: args.connectionId,
    messages: intake.accepted,
  });
  const work = progress.actionable.slice(0, MAX_MESSAGES_PER_DELIVERY);
  const aiTimeBudget: ReconAiTimeBudget = { remainingMs: RECON_AI_TIME_BUDGET_MS };
  const documentReadBudget = { remaining: RECON_DOCUMENT_ATTACHMENTS_PER_RUN };
  let visited = 0;
  let deadlineReached = false;

  for (const message of work) {
    if (
      args.deadlineAtMs !== undefined &&
      !canStartGmailWork(
        args.deadlineAtMs,
        GMAIL_RECON_NON_AI_RESERVATION_MS
      )
    ) {
      deadlineReached = true;
      break;
    }
    visited += 1;
    const claim = await claimMessage({
      orgId: args.orgId,
      connectionId: args.connectionId,
      historyId,
      message,
    });
    if (claim.kind === "terminal") continue;
    if (claim.kind === "pending") {
      progress.pendingIds.add(message.id);
      continue;
    }
    if (claim.kind === "fallback") {
      await surfaceExhaustedMessage({
        orgId: args.orgId,
        connectionId: args.connectionId,
        message,
        historyId,
        ledgerId: claim.id,
        attempts: claim.attempts,
      });
      continue;
    }
    if (args.deadlineAtMs !== undefined) {
      const availableForAi = Math.max(
        0,
        gmailWorkRemainingMs(args.deadlineAtMs) -
          GMAIL_RECON_NON_AI_RESERVATION_MS
      );
      aiTimeBudget.remainingMs = Math.min(
        aiTimeBudget.remainingMs,
        availableForAi
      );
    }
    await processClaimedMessage({
      orgId: args.orgId,
      connectionId: args.connectionId,
      message,
      historyId,
      ledgerId: claim.id,
      attempts: claim.attempts,
      aiTimeBudget,
      documentReadBudget,
    });
  }

  if (progress.pendingIds.size > 0) {
    throw new GmailReconBridgeRetryableError(
      "Another delivery is still processing Gmail recon work",
      "processing_pending"
    );
  }
  if (deadlineReached) {
    throw new GmailReconBridgeRetryableError(
      "Gmail recon stopped before the route deadline",
      "deadline_reached"
    );
  }
  if (progress.actionable.length > visited) {
    throw new GmailReconBridgeRetryableError(
      "Gmail recon delivery bound reached",
      "delivery_limit"
    );
  }
}
