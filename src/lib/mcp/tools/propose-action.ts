import { z } from "zod";
import { findInboxAction } from "@/lib/inbox/actions/catalog";
import { mcpDeepLink } from "@/lib/mcp/envelope";
import { defineMcpTool } from "@/lib/mcp/tool-definition";

const actionArgumentValue = z.union([
  z.string().trim().max(500),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);

const actionArguments = z
  .record(z.string().trim().min(1).max(60), actionArgumentValue)
  .superRefine((args, context) => {
    if (Object.keys(args).length > 10) {
      context.addIssue({
        code: "custom",
        message: "At most 10 action arguments may be submitted",
      });
    }
    if (new TextEncoder().encode(JSON.stringify(args)).length > 4096) {
      context.addIssue({
        code: "custom",
        message: "Action arguments may be at most 4096 bytes",
      });
    }
  });

export const PROPOSE_ACTION_INPUT_SCHEMA = z
  .object({
    itemId: z.string().trim().min(1).max(100),
    actionId: z.string().trim().min(1).max(120),
    args: actionArguments.default({}),
    reasoning: z.string().trim().min(4).max(1000),
    expectedVersion: z.number().int().min(1),
    expectedFingerprint: z.string().trim().min(1).max(200),
  })
  .strict();

export const PROPOSE_ACTION_OUTPUT_ALLOWLIST = [
  "ok",
  "created",
  "proposal.id",
  "proposal.itemId",
  "proposal.actionId",
  "proposal.actionLabel",
  "proposal.actionVersion",
  "proposal.expectedVersion",
  "proposal.expectedFingerprint",
  "proposal.status",
  "proposal.createdAt",
  "error.code",
  "error.message",
  "asOf",
  "deepLink",
] as const;

/** Persist an inert connector intent against an existing producer-owned card. */
export function createProposeActionTool() {
  return defineMcpTool({
    name: "propose_action",
    title: "Propose a decision-queue action",
    kind: "write",
    requiredCapability: "propose",
    description:
      "Persist an attributable action proposal for the exact current decision-queue finding. This does not execute the action, change money, send a message, dismiss work, or create a finding. Use the item version, fingerprint, suggested action, and suggestedActionInput contract returned by list_pending_proposals.",
    inputSchema: PROPOSE_ACTION_INPUT_SCHEMA,
    outputAllowlist: PROPOSE_ACTION_OUTPUT_ALLOWLIST,
    auditAction: "mcp.propose_action",
    minRole: ["owner", "admin"],
    acceptsFreeText: true,
    handler: async (input, context) => {
      if (!context.propose) {
        throw new Error(
          "MCP registry invariant: propose_action execution was not bound"
        );
      }
      const asOf = new Date();
      const deepLink = mcpDeepLink("/decisions");
      const result = await context.propose(
        ({ inboxProposals }) => inboxProposals.create(input, asOf),
        { entityType: "McpInboxProposal" }
      );

      if (!result.ok) {
        return {
          ok: false,
          error: { code: result.code, message: result.message },
          asOf: asOf.toISOString(),
          deepLink,
        };
      }

      const action = findInboxAction(result.proposal.actionId);
      return {
        ok: true,
        created: result.created,
        proposal: {
          id: result.proposal.id,
          itemId: result.proposal.itemId,
          actionId: result.proposal.actionId,
          actionLabel: action?.label ?? "Open in the app",
          actionVersion: result.proposal.actionVersion,
          expectedVersion: result.proposal.expectedVersion,
          expectedFingerprint: result.proposal.expectedFingerprint,
          status: result.proposal.status,
          createdAt: result.proposal.createdAt,
        },
        asOf: asOf.toISOString(),
        deepLink,
      };
    },
  });
}
