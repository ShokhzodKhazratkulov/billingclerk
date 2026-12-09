import {
  MCP_FULL_INBOX_V1_CAPABILITY,
  mcpGrantHasCapability,
  type McpCapability,
} from "./capabilities";

/** The low-risk execution surface behind the `Limited actions` consent tier. */
export const MCP_LIMITED_INBOX_ACTIONS = [
  "pipeline.acknowledge_alarm",
] as const;

/**
 * The action set covered by one explicit `Full TMS actions` consent generation.
 *
 * This list is intentionally frozen and duplicated from the current action
 * catalog rather than derived from it. A future catalog entry must NOT become
 * remotely executable for every existing full-access grant merely because a
 * deploy added it. Widening requires a new versioned capability and re-consent.
 */
export const MCP_FULL_INBOX_V1_ACTIONS = [
  "item.snooze",
  "item.dismiss",
  "item.undismiss",
  "pipeline.acknowledge_alarm",
  "recon.book_payment",
  "recon.book_short_pay",
  "recon.book_over_pay",
  "recon.link_payer_and_rematch",
  "recon.classify_not_billing",
  "recon.retry_parse",
  "recon.retry_parse_sender",
  "verify.accept_parsed_value",
  "ar.send_dunning",
  "ar.mark_disputed",
] as const;

export type McpExecutableInboxAction =
  (typeof MCP_FULL_INBOX_V1_ACTIONS)[number];

export function hasMcpFullInboxV1Access(
  capabilities: readonly McpCapability[]
): boolean {
  return mcpGrantHasCapability(
    capabilities,
    MCP_FULL_INBOX_V1_CAPABILITY
  );
}

export function isMcpExecutableInboxAction(
  actionId: string,
  capabilities: readonly McpCapability[]
): actionId is McpExecutableInboxAction {
  const allowlist = hasMcpFullInboxV1Access(capabilities)
    ? MCP_FULL_INBOX_V1_ACTIONS
    : MCP_LIMITED_INBOX_ACTIONS;
  return (allowlist as readonly string[]).includes(actionId);
}

/** Stable crash-recovery identity for the one canonical decision receipt. */
export function mcpProposalDecisionRequestId(proposalId: string): string {
  return `mcp-proposal:${proposalId}:execute:v1`;
}
