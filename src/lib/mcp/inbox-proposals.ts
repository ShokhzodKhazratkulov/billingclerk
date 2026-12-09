import "server-only";

import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { isUniqueViolation } from "@/lib/prisma-errors";
import {
  findInboxAction,
  inboxActionAppliesToKind,
} from "@/lib/inbox/actions/catalog";
import { canonicalJson, deriveProposeDedupeKey } from "./propose-key";
import type { McpSession } from "./session";
import { mcpProposalDecisionRequestId } from "./inbox-action-policy";

const OPEN_ITEM_STATES = ["Open", "Escalated", "Blocked"] as const;
const CREATE_SAVEPOINT = "mcp_inbox_proposal_create";

export interface CreateMcpInboxProposalInput {
  readonly itemId: string;
  readonly actionId: string;
  readonly args: Record<string, unknown>;
  readonly reasoning: string;
  readonly expectedVersion: number;
  readonly expectedFingerprint: string;
}

export interface McpInboxProposalSummary {
  readonly id: string;
  readonly itemId: string;
  readonly actionId: string;
  readonly actionVersion: number;
  readonly expectedVersion: number;
  readonly expectedFingerprint: string;
  readonly status: string;
  readonly commandId: string | null;
  readonly resultCode: string | null;
  readonly createdAt: Date;
  readonly completedAt: Date | null;
}

export type CreateMcpInboxProposalResult =
  | {
      readonly ok: true;
      readonly created: boolean;
      readonly proposal: McpInboxProposalSummary;
    }
  | {
      readonly ok: false;
      readonly code:
        | "item_not_found"
        | "item_not_decidable"
        | "stale_item"
        | "no_verified_suggestion"
        | "action_unknown"
        | "action_not_applicable"
        | "role_denied"
        | "invalid_args"
        | "proposal_conflict";
      readonly message: string;
    };

const PROPOSAL_SELECT = {
  id: true,
  itemId: true,
  actionKey: true,
  actionVersion: true,
  expectedVersion: true,
  expectedFingerprint: true,
  status: true,
  commandId: true,
  resultCode: true,
  createdAt: true,
  completedAt: true,
} as const;

type ProposalRow = Prisma.McpInboxProposalGetPayload<{
  select: typeof PROPOSAL_SELECT;
}>;

function summary(row: ProposalRow): McpInboxProposalSummary {
  return {
    id: row.id,
    itemId: row.itemId,
    actionId: row.actionKey,
    actionVersion: row.actionVersion,
    expectedVersion: row.expectedVersion,
    expectedFingerprint: row.expectedFingerprint,
    status: row.status,
    commandId: row.commandId,
    resultCode: row.resultCode,
    createdAt: row.createdAt,
    completedAt: row.completedAt,
  };
}

function argsHash(args: unknown): string {
  return createHash("sha256").update(canonicalJson(args), "utf8").digest("hex");
}

/**
 * Persist one connector suggestion against facts an Inbox producer already
 * verified. The connector cannot invent a card, replace the producer's action,
 * or alter the InboxItem: it may only copy that card's current action into an
 * inert, attributable intent for a later `decide_proposal` call.
 */
export async function createMcpInboxProposal(
  tx: Prisma.TransactionClient,
  actor: McpSession,
  now: Date,
  input: CreateMcpInboxProposalInput
): Promise<CreateMcpInboxProposalResult> {
  const item = await tx.inboxItem.findFirst({
    where: { orgId: actor.orgId, id: input.itemId },
    select: {
      id: true,
      kind: true,
      state: true,
      version: true,
      sourceFingerprint: true,
      proposedActionKey: true,
    },
  });
  if (!item) {
    return { ok: false, code: "item_not_found", message: "No such decision item exists in this organization." };
  }
  if (!(OPEN_ITEM_STATES as readonly string[]).includes(item.state)) {
    return {
      ok: false,
      code: "item_not_decidable",
      message: "This decision item is not currently open for a decision.",
    };
  }
  if (
    item.version !== input.expectedVersion ||
    item.sourceFingerprint !== input.expectedFingerprint
  ) {
    return {
      ok: false,
      code: "stale_item",
      message: "The decision item changed. List pending proposals again before proposing an action.",
    };
  }
  if (item.proposedActionKey === null || item.proposedActionKey !== input.actionId) {
    return {
      ok: false,
      code: "no_verified_suggestion",
      message: "The requested action is not the current action attached to this verified decision-queue finding.",
    };
  }

  const action = findInboxAction(input.actionId);
  if (!action) {
    return { ok: false, code: "action_unknown", message: "This action is not registered." };
  }
  if (!inboxActionAppliesToKind(action, item.kind)) {
    return {
      ok: false,
      code: "action_not_applicable",
      message: "This action does not apply to this kind of decision-queue finding.",
    };
  }
  if (!(action.requiredRoles as readonly string[]).includes(actor.role)) {
    return {
      ok: false,
      code: "role_denied",
      message: "Your current organization role cannot propose this action.",
    };
  }
  if (!(action.fromStates as readonly string[]).includes(item.state)) {
    return {
      ok: false,
      code: "item_not_decidable",
      message: "This action cannot run from the decision item's current state.",
    };
  }
  const parsedArgs = action.input.safeParse(input.args);
  if (!parsedArgs.success) {
    return {
      ok: false,
      code: "invalid_args",
      message: `The action arguments are invalid: ${parsedArgs.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ")}`,
    };
  }

  const dedupeKey = deriveProposeDedupeKey({
    orgId: actor.orgId,
    agent: "mcp-inbox",
    actionType: action.id,
    entityType: "InboxItem",
    entityId: item.id,
    payload: {
      actionVersion: action.version,
      args: parsedArgs.data,
      expectedVersion: item.version,
      expectedFingerprint: item.sourceFingerprint,
    },
    reasoning: input.reasoning,
  });

  // A producer may update/reopen the same item after an earlier connector saw
  // it. That stale proposal must not hold the partial unique slot forever. This
  // is not a connector dismissal: only a mismatch against the producer-owned
  // current snapshot can supersede it, and the Inbox finding itself is untouched.
  await tx.mcpInboxProposal.updateMany({
    where: {
      orgId: actor.orgId,
      itemId: item.id,
      status: "Proposed",
      OR: [
        // prisma-not-ok: all three proposal identity columns are NOT NULL.
        { expectedVersion: { not: item.version } },
        // prisma-not-ok: expectedFingerprint is NOT NULL.
        { expectedFingerprint: { not: item.sourceFingerprint } },
        // prisma-not-ok: actionKey is NOT NULL.
        { actionKey: { not: action.id } },
      ],
    },
    data: { status: "Superseded", supersededAt: now },
  });

  await tx.$executeRawUnsafe(`SAVEPOINT ${CREATE_SAVEPOINT}`);
  try {
    const created = await tx.mcpInboxProposal.create({
      data: {
        orgId: actor.orgId,
        itemId: item.id,
        actionKey: action.id,
        actionVersion: action.version,
        actionArgs: parsedArgs.data as Prisma.InputJsonValue,
        argsHash: argsHash(parsedArgs.data),
        reasoning: input.reasoning,
        expectedVersion: item.version,
        expectedFingerprint: item.sourceFingerprint,
        dedupeKey,
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.role,
        actorChannel: "mcp",
        actorClientId: actor.clientId,
        actorGrantId: actor.grantId,
        createdAt: now,
      },
      select: PROPOSAL_SELECT,
    });
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${CREATE_SAVEPOINT}`);
    return { ok: true, created: true, proposal: summary(created) };
  } catch (error) {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${CREATE_SAVEPOINT}`);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${CREATE_SAVEPOINT}`);
    if (!isUniqueViolation(error)) throw error;

    const existing = await tx.mcpInboxProposal.findFirst({
      where: {
        orgId: actor.orgId,
        status: "Proposed",
        OR: [{ dedupeKey }, { itemId: item.id }],
      },
      select: { ...PROPOSAL_SELECT, dedupeKey: true },
    });
    if (!existing) throw error;
    if (existing.dedupeKey !== dedupeKey) {
      return {
        ok: false,
        code: "proposal_conflict",
        message: "A different connector proposal is already open for this decision item.",
      };
    }
    return { ok: true, created: false, proposal: summary(existing) };
  }
}

export type CompleteMcpInboxProposalResult =
  | { readonly ok: true; readonly completed: boolean; readonly proposal: McpInboxProposalSummary }
  | {
      readonly ok: false;
      readonly code: "proposal_not_found" | "command_not_verified" | "proposal_conflict";
      readonly message: string;
    };

/**
 * Finalize only after the canonical InboxCommand proves a successful decision.
 * If the process dies after the effect but before this transaction, a retry uses
 * the same request id, replays the command, and safely reaches this update.
 */
export async function completeMcpInboxProposal(
  tx: Prisma.TransactionClient,
  actor: McpSession,
  now: Date,
  input: { readonly proposalId: string; readonly commandId: string }
): Promise<CompleteMcpInboxProposalResult> {
  const proposal = await tx.mcpInboxProposal.findFirst({
    where: { orgId: actor.orgId, id: input.proposalId },
    select: PROPOSAL_SELECT,
  });
  if (!proposal) {
    return { ok: false, code: "proposal_not_found", message: "No such connector proposal exists." };
  }
  if (proposal.status === "Completed") {
    if (proposal.commandId !== input.commandId) {
      return {
        ok: false,
        code: "proposal_conflict",
        message: "This connector proposal was completed by a different decision receipt.",
      };
    }
    return { ok: true, completed: false, proposal: summary(proposal) };
  }
  if (proposal.status !== "Proposed") {
    return {
      ok: false,
      code: "proposal_conflict",
      message: "This connector proposal was superseded by a newer decision-queue finding.",
    };
  }

  const command = await tx.inboxCommand.findFirst({
    where: {
      orgId: actor.orgId,
      id: input.commandId,
      itemId: proposal.itemId,
      actionKey: proposal.actionKey,
      requestId: mcpProposalDecisionRequestId(proposal.id),
      status: { in: ["Succeeded", "Reconciled"] },
      actorChannel: "mcp",
    },
    select: { id: true, resultCode: true },
  });
  if (!command?.resultCode) {
    return {
      ok: false,
      code: "command_not_verified",
      message: "The decision does not have a verified successful receipt.",
    };
  }

  const updated = await tx.mcpInboxProposal.updateMany({
    where: { orgId: actor.orgId, id: proposal.id, status: "Proposed", commandId: null },
    data: {
      status: "Completed",
      commandId: command.id,
      resultCode: command.resultCode,
      completedAt: now,
      decidedByUserId: actor.userId,
      decidedByClientId: actor.clientId,
      decidedByGrantId: actor.grantId,
    },
  });
  const settled = await tx.mcpInboxProposal.findFirst({
    where: { orgId: actor.orgId, id: proposal.id },
    select: PROPOSAL_SELECT,
  });
  if (!settled || settled.commandId !== command.id) {
    return {
      ok: false,
      code: "proposal_conflict",
      message: "The connector proposal changed while its decision was being recorded.",
    };
  }
  return { ok: true, completed: updated.count === 1, proposal: summary(settled) };
}
