import { z } from "zod";
import {
  inboxAfterCursor,
  inboxCursorScopeHash,
  mintInboxCursor,
  verifyInboxCursor,
  type InboxCursorFields,
} from "@/lib/inbox/cursor";
import { findInboxAction } from "@/lib/inbox/actions/catalog";
import { inboxIntelligenceDisplayCopy } from "@/lib/inbox/intelligence-display";
import { inboxKindPresentation } from "@/lib/inbox/presentation";
import {
  listEnvelope,
  mcpDeepLink,
  wrapUntrustedContent,
} from "@/lib/mcp/envelope";
import {
  defineMcpTool,
  MCP_LIST_TOTALS_INSTRUCTION,
} from "@/lib/mcp/tool-definition";
import { formatUSD } from "@/lib/money";

const MAX_PAGE_SIZE = 50;
const OPEN_STATES = ["Open", "Escalated", "Blocked"] as const;
const PENDING_PROPOSALS_FILTER_HASH = inboxCursorScopeHash(
  "mcp:list_pending_proposals:v1"
);

export const PENDING_PROPOSALS_OUTPUT_ALLOWLIST = [
  "items.itemId",
  "items.title",
  "items.category",
  "items.finding",
  "items.state",
  "items.priority",
  "items.exposureKnown",
  "items.exposureCents",
  "items.exposureFormatted",
  "items.exposureBasis",
  "items.suggestedActionId",
  "items.suggestedActionLabel",
  "items.suggestedActionDescription",
  "items.suggestedActionInput.acceptsNoArguments",
  "items.suggestedActionInput.requiredTextField",
  "items.suggestedActionInput.requiredTextPrompt",
  "items.suggestedActionInput.requiredTextMinLength",
  "items.suggestedActionInput.defaults.name",
  "items.suggestedActionInput.defaults.value",
  "items.suggestedActionInput.fields.name",
  "items.suggestedActionInput.fields.type",
  "items.suggestedActionInput.fields.required",
  "items.suggestedActionInput.fields.maxLength",
  "items.suggestedActionInput.fields.selection",
  "items.suggestedActionInput.fields.description",
  "items.suggestedActionInput.fields.suggestedValue",
  "items.suggestedActionInput.fields.suggestedLabel",
  "items.expectedVersion",
  "items.expectedFingerprint",
  "items.connectorProposalId",
  "items.connectorProposalStatus",
  "items.sourceLinks.kind",
  "items.sourceLinks.label",
  "items.sourceLinks.href",
  "items.deepLink",
  "returned",
  "totalCount",
  "truncated",
  "hasMore",
  "nextCursor",
  "totals.pendingCount",
  "totals.unpricedCount",
  "asOf",
  "deepLink",
] as const;

export function createListPendingProposalsTool() {
  return defineMcpTool({
    name: "list_pending_proposals",
    title: "List pending decisions",
    kind: "list",
    description:
      `List current verified decision-queue findings and their server-approved suggested actions. ${MCP_LIST_TOTALS_INSTRUCTION} Use the exact source links instead of guessing a Billing load or email.`,
    inputSchema: z
      .object({
        limit: z.number().int().min(1).max(MAX_PAGE_SIZE).default(25),
        cursor: z.string().trim().min(1).max(2048).optional(),
      })
      .strict(),
    outputAllowlist: PENDING_PROPOSALS_OUTPUT_ALLOWLIST,
    auditAction: "mcp.list_pending_proposals",
    minRole: ["owner", "admin", "accountant"],
    acceptsFreeText: false,
    handler: async ({ limit, cursor: cursorToken }, context) => {
      let cursor: InboxCursorFields | null = null;
      if (cursorToken !== undefined) {
        const verified = verifyInboxCursor(cursorToken, {
          orgId: context.session.orgId,
          filterHash: PENDING_PROPOSALS_FILTER_HASH,
        });
        if (verified.status !== "valid") {
          throw new Error(
            `list_pending_proposals cursor rejected: ${verified.status}`
          );
        }
        cursor = verified.cursor;
      }
      const asOf = cursor === null ? new Date() : new Date(cursor.asOf);
      return context.read(async ({ db, inboxSourceLinks }) => {
        const baseWhere = {
          orgId: context.session.orgId,
          state: { in: [...OPEN_STATES] },
          // prisma-not-ok: NULL means no suggested action and is intentionally excluded.
          proposedActionKey: { not: null },
          createdAt: { lte: asOf },
        };
        const [rawRows, totalCount, unpricedCount] = await Promise.all([
          db.inboxItem.findMany({
            where:
              cursor === null
                ? baseWhere
                : { AND: [baseWhere, inboxAfterCursor(cursor)] },
            select: {
              id: true,
              kind: true,
              reasonCode: true,
              state: true,
              priorityTier: true,
              exposureCents: true,
              exposureBasis: true,
              version: true,
              sourceFingerprint: true,
              proposedActionKey: true,
              proposedArgs: true,
              priorityRank: true,
              exposureBand: true,
              priorityAt: true,
              customerId: true,
              loadId: true,
              financialsId: true,
              evidenceId: true,
            },
            orderBy: [
              { priorityRank: "asc" },
              { exposureBand: "asc" },
              { exposureCents: "desc" },
              { priorityAt: "asc" },
              { id: "asc" },
            ],
            take: limit + 1,
          }),
          db.inboxItem.count({ where: baseWhere }),
          db.inboxItem.count({
            where: { ...baseWhere, exposureCents: null },
          }),
        ]);
        const hasMore = rawRows.length > limit;
        const rows = hasMore ? rawRows.slice(0, limit) : rawRows;
        const [proposals, linksByItem] = await Promise.all([
          rows.length === 0
            ? Promise.resolve([])
            : db.mcpInboxProposal.findMany({
                where: {
                  orgId: context.session.orgId,
                  status: "Proposed",
                  itemId: { in: rows.map((row) => row.id) },
                },
                select: {
                  id: true,
                  itemId: true,
                  status: true,
                  expectedVersion: true,
                  expectedFingerprint: true,
                  actionKey: true,
                },
              }),
          inboxSourceLinks(rows),
        ]);
        const proposalByItem = new Map(
          proposals
            .filter((proposal) => {
              const row = rows.find((item) => item.id === proposal.itemId);
              return (
                row !== undefined &&
                proposal.expectedVersion === row.version &&
                proposal.expectedFingerprint === row.sourceFingerprint &&
                proposal.actionKey === row.proposedActionKey
              );
            })
            .map((proposal) => [proposal.itemId, proposal] as const)
        );

        const items = rows.map((row) => {
          const presentation = inboxKindPresentation(row.kind);
          const finding = inboxIntelligenceDisplayCopy({
            kind: row.kind,
            proposedArgs: row.proposedArgs,
            exposureCents: row.exposureCents,
            fallbackSummary: presentation.title,
            fallbackWhyNow: "Open the current sources before acting.",
            includeClaimedReference: false,
          }).summary;
          const action = row.proposedActionKey
            ? findInboxAction(row.proposedActionKey)
            : null;
          const proposal = proposalByItem.get(row.id) ?? null;
          const sourceLinks = (linksByItem.get(row.id) ?? []).map((link) => ({
            kind: link.kind,
            label: wrapUntrustedContent(link.label),
            href: mcpDeepLink(link.href),
          }));
          const payerSuggestion = readPayerSuggestion(row.proposedArgs);
          const connectorFields = (action?.connectorInputFields ?? []).map(
            (field) => {
              const fallbackAvailable =
                field.itemFallback === "customerId" &&
                typeof row.customerId === "string" &&
                row.customerId.length > 0;
              const suggestion =
                field.selection === "suggested_customer"
                  ? payerSuggestion
                  : null;
              return {
                name: field.name,
                type: field.type,
                required: field.required ||
                  (field.itemFallback !== null && !fallbackAvailable),
                maxLength: field.maxLength,
                selection: field.selection,
                description: field.description,
                suggestedValue: suggestion?.customerId ?? null,
                suggestedLabel:
                  suggestion === null
                    ? null
                    : wrapUntrustedContent(suggestion.customerName),
              };
            }
          );
          const dynamicDefaults = connectorFields.flatMap((field) =>
            field.suggestedValue === null
              ? []
              : [{ name: field.name, value: field.suggestedValue }]
          );
          return {
            itemId: row.id,
            title: presentation.title,
            category: presentation.eyebrow,
            finding: wrapUntrustedContent(finding),
            state: row.state,
            priority: row.priorityTier,
            exposureKnown: row.exposureCents !== null,
            ...(row.exposureCents === null
              ? {}
              : {
                  exposureCents: row.exposureCents,
                  exposureFormatted: formatUSD(row.exposureCents),
                }),
            exposureBasis: row.exposureBasis,
            suggestedActionId: row.proposedActionKey,
            suggestedActionLabel: action?.label ?? "Open in the app",
            suggestedActionDescription:
              action?.description ?? "Open this finding in Haulspan.",
            suggestedActionInput: {
              acceptsNoArguments:
                action !== null &&
                action.reasonField === null &&
                Object.keys(action.defaultArgs).length === 0 &&
                connectorFields.every((field) => !field.required),
              requiredTextField: action?.reasonField ?? null,
              requiredTextPrompt: action?.reasonPrompt ?? null,
              requiredTextMinLength: action?.reasonMinLength ?? null,
              defaults: [
                ...Object.entries(action?.defaultArgs ?? {}).map(
                  ([name, value]) => ({ name, value })
                ),
                ...dynamicDefaults,
              ],
              fields: connectorFields,
            },
            expectedVersion: row.version,
            expectedFingerprint: row.sourceFingerprint,
            connectorProposalId: proposal?.id ?? null,
            connectorProposalStatus:
              proposal === null ? "not_proposed" : "awaiting_decision",
            sourceLinks,
            deepLink: sourceLinks[0]?.href ?? mcpDeepLink("/decisions"),
          };
        });

        const last = rows.at(-1) ?? null;
        const nextCursor =
          hasMore && last !== null
            ? mintInboxCursor({
                orgId: context.session.orgId,
                priorityRank: last.priorityRank,
                exposureBand: last.exposureBand,
                exposureCents: last.exposureCents,
                priorityAt: last.priorityAt.toISOString(),
                id: last.id,
                asOf: asOf.toISOString(),
                filterHash: PENDING_PROPOSALS_FILTER_HASH,
              })
            : null;

        return listEnvelope({
          items,
          totalCount,
          totals: { pendingCount: totalCount, unpricedCount },
          asOf,
          pagination: { hasMore, nextCursor },
          deepLink: mcpDeepLink("/decisions"),
          allowlist: PENDING_PROPOSALS_OUTPUT_ALLOWLIST,
        });
      }, { entityType: "InboxItem" });
    },
  });
}

interface ConnectorPayerSuggestion {
  customerId: string;
  customerName: string;
}

/** proposedArgs is producer-owned JSON. Expose only the bounded customer pair
 * that the payer-link action understands; never echo the payer key or the rest
 * of the producer payload across MCP. */
function readPayerSuggestion(value: unknown): ConnectorPayerSuggestion | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const raw = (value as { payerSuggestion?: unknown }).payerSuggestion;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const candidate = raw as { customerId?: unknown; customerName?: unknown };
  if (typeof candidate.customerId !== "string") return null;
  const customerId = candidate.customerId.trim();
  if (customerId.length === 0 || customerId.length > 60) return null;
  const customerName =
    typeof candidate.customerName === "string"
      ? candidate.customerName.trim().slice(0, 160)
      : "Suggested customer";
  return {
    customerId,
    customerName: customerName.length > 0 ? customerName : "Suggested customer",
  };
}
