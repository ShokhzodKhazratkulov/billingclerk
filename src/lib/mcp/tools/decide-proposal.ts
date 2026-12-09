import { z } from "zod";
import { mcpDeepLink } from "@/lib/mcp/envelope";
import { defineMcpTool } from "@/lib/mcp/tool-definition";

const inputSchema = z
  .object({
    proposalId: z.string().trim().min(1).max(100),
    verdict: z.literal("approve"),
  })
  .strict();

export const DECIDE_PROPOSAL_OUTPUT_ALLOWLIST = [
  "ok",
  "proposalId",
  "actionId",
  "actionLabel",
  "outcome",
  "resultCode",
  "commandId",
  "itemState",
  "replayed",
  "completed",
  "error.code",
  "error.message",
  "asOf",
  "deepLink",
] as const;

export function createDecideProposalTool() {
  return defineMcpTool({
    name: "decide_proposal",
    title: "Approve a connector proposal",
    kind: "write",
    requiredCapability: "write",
    description:
      "Approve one durable TMS proposal within the selected organization, the user's live Haulspan role, and the access level explicitly granted to this connector. Limited actions can acknowledge a system-health alert only. Full TMS actions can execute the frozen v1 operational action set, including money changes and outbound email, through Haulspan's canonical live re-check, idempotency, audit, and outcome-verification path.",
    inputSchema,
    outputAllowlist: DECIDE_PROPOSAL_OUTPUT_ALLOWLIST,
    auditAction: "mcp.decide_proposal",
    minRole: ["owner", "admin"],
    acceptsFreeText: false,
    handler: async ({ proposalId }, context) => {
      const asOf = new Date();
      const deepLink = mcpDeepLink("/decisions");
      if (!context.decideInboxProposal) {
        throw new Error(
          "MCP registry invariant: decide_proposal execution was not bound"
        );
      }
      const result = await context.decideInboxProposal(proposalId, asOf);
      return {
        ...result,
        asOf: asOf.toISOString(),
        deepLink,
      };
    },
  });
}
