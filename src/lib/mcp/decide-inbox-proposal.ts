import "server-only";

import { findInboxAction } from "@/lib/inbox/actions/catalog";
import { executeInboxAction } from "@/lib/inbox/executor";
import { isPaymentCutoverError } from "@/lib/payments/payment-errors";
import {
  hasMcpFullInboxV1Access,
  isMcpExecutableInboxAction,
  mcpProposalDecisionRequestId,
} from "./inbox-action-policy";
import type { McpSession } from "./session";
import type { McpToolContext } from "./tool-definition";

interface DecideMcpInboxProposalInput {
  readonly actor: McpSession;
  readonly proposalId: string;
  readonly now: Date;
  readonly read: McpToolContext["read"];
  readonly write: NonNullable<McpToolContext["write"]>;
}

/**
 * The exact mutation-bearing operation bound by the registry after the live
 * role/write-capability gates. Tool wrappers cannot import the Inbox executor;
 * they receive only this proposal-scoped verb.
 */
export async function decideMcpInboxProposal({
  actor,
  proposalId,
  now,
  read,
  write,
}: DecideMcpInboxProposalInput): Promise<Record<string, unknown>> {
  const proposal = await read(
    ({ db }) =>
      db.mcpInboxProposal.findFirst({
        where: { orgId: actor.orgId, id: proposalId },
        select: {
          id: true,
          itemId: true,
          actionKey: true,
          actionArgs: true,
          expectedVersion: true,
          expectedFingerprint: true,
          status: true,
          commandId: true,
          resultCode: true,
        },
      }),
    { entityType: "McpInboxProposal", entityId: proposalId }
  );

  if (!proposal) {
    return {
      ok: false,
      error: {
        code: "proposal_not_found",
        message: "No such connector proposal exists in this organization.",
      },
    };
  }

  const action = findInboxAction(proposal.actionKey);
  const actionLabel = action?.label ?? "Open in the app";
  if (proposal.status === "Completed") {
    return {
      ok: true,
      proposalId: proposal.id,
      actionId: proposal.actionKey,
      actionLabel,
      outcome: "succeeded",
      resultCode: proposal.resultCode,
      commandId: proposal.commandId,
      itemState: null,
      replayed: true,
      completed: true,
    };
  }
  if (proposal.status !== "Proposed") {
    return {
      ok: false,
      proposalId: proposal.id,
      actionId: proposal.actionKey,
      actionLabel,
      error: {
        code: "proposal_superseded",
        message:
          "The decision finding changed after this proposal was created. List pending proposals again; no action was executed.",
      },
    };
  }

  if (
    !action ||
    !isMcpExecutableInboxAction(proposal.actionKey, actor.capabilities)
  ) {
    const needsFullAccess =
      action !== null && !hasMcpFullInboxV1Access(actor.capabilities);
    return {
      ok: false,
      proposalId: proposal.id,
      actionId: proposal.actionKey,
      actionLabel,
      error: {
        code: needsFullAccess
          ? "full_access_required"
          : "action_requires_app",
        message: needsFullAccess
          ? "This action is outside the connector's Limited actions grant. Reconnect it and explicitly choose Full TMS actions, or approve this proposal in Decisions. No action was executed."
          : "This action is not covered by this connector's consent generation. Review and approve it in Decisions. No action was executed.",
      },
    };
  }

  let result: Awaited<ReturnType<typeof executeInboxAction>>;
  try {
    result = await executeInboxAction({
      orgId: actor.orgId,
      actor: {
        orgId: actor.orgId,
        userId: actor.userId,
        email: actor.email,
        role: actor.role,
        channel: "mcp",
        clientId: actor.clientId,
        grantId: actor.grantId,
      },
      itemId: proposal.itemId,
      actionId: proposal.actionKey,
      requestId: mcpProposalDecisionRequestId(proposal.id),
      args: proposal.actionArgs,
      expectedVersion: proposal.expectedVersion,
      expectedFingerprint: proposal.expectedFingerprint,
      now,
    });
  } catch (error) {
    if (!isPaymentCutoverError(error)) throw error;
    return {
      ok: false,
      proposalId: proposal.id,
      actionId: proposal.actionKey,
      actionLabel,
      completed: false,
      error: {
        code: error.reason,
        message: error.message,
        retryAfterSeconds: 30,
      },
    };
  }

  if (result.outcome !== "succeeded") {
    return {
      ok: false,
      proposalId: proposal.id,
      actionId: proposal.actionKey,
      actionLabel,
      outcome: result.outcome,
      resultCode: result.resultCode,
      commandId: result.commandId,
      itemState: result.itemState,
      replayed: result.replayed,
      completed: false,
      error: {
        code: result.resultCode,
        message:
          "The decision-queue action was not completed. Review the current finding in the app.",
      },
    };
  }

  const completion = await write(
    ({ inboxProposals }) =>
      inboxProposals.complete(
        { proposalId: proposal.id, commandId: result.commandId },
        now
      ),
    { entityType: "McpInboxProposal", entityId: proposal.id }
  );
  if (!completion.ok) {
    // The effect has a canonical deterministic InboxCommand receipt. Throw so
    // a retry replays that receipt and repairs proposal finalization.
    throw new Error(
      `MCP proposal completion failed after InboxCommand success: ${completion.code}`
    );
  }

  return {
    ok: true,
    proposalId: proposal.id,
    actionId: proposal.actionKey,
    actionLabel,
    outcome: result.outcome,
    resultCode: result.resultCode,
    commandId: result.commandId,
    itemState: result.itemState,
    replayed: result.replayed,
    completed: true,
  };
}
