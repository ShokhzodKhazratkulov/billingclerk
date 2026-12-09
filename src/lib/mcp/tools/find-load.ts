import { z } from "zod";
import {
  listEnvelope,
  mcpDeepLink,
  wrapUntrustedContent,
} from "@/lib/mcp/envelope";
import {
  defineMcpTool,
  MCP_LIST_TOTALS_INSTRUCTION,
} from "@/lib/mcp/tool-definition";

const inputSchema = z
  .object({ reference: z.string().trim().min(1).max(100) })
  .strict();

export const FIND_LOAD_OUTPUT_ALLOWLIST = [
  "items.loadId",
  "items.loadNumber",
  "items.brokerName",
  "items.origin",
  "items.destination",
  "items.status",
  "items.confidence",
  "items.deepLink",
  "returned",
  "totalCount",
  "truncated",
  "totals.candidateCount",
  "asOf",
  "deepLink",
] as const;

export function shapeFindLoadCandidate(
  candidate: {
    id: string;
    loadNumber: string | null;
    customerName: string;
    origin: string;
    destination: string;
    status: string;
  },
  reference: string
) {
  const normalizedReference = reference.trim().toLocaleLowerCase("en-US");
  const normalizedLoadNumber = candidate.loadNumber
    ?.trim()
    .toLocaleLowerCase("en-US");
  return {
    loadId: candidate.id,
    loadNumber:
      candidate.loadNumber == null
        ? null
        : wrapUntrustedContent(candidate.loadNumber),
    brokerName: wrapUntrustedContent(candidate.customerName),
    origin: wrapUntrustedContent(candidate.origin),
    destination: wrapUntrustedContent(candidate.destination),
    status: candidate.status,
    confidence:
      normalizedLoadNumber === normalizedReference ? "exact" : "partial",
    deepLink: mcpDeepLink(`/dispatch?load=${encodeURIComponent(candidate.id)}`),
  };
}

export function createFindLoadTool() {
  return defineMcpTool({
    name: "find_load",
    title: "Find load",
    kind: "list",
    description: `Find candidate loads for a free-text reference. Exact means only a load-number equality; all other matcher hits are partial. ${MCP_LIST_TOTALS_INSTRUCTION}`,
    inputSchema,
    outputAllowlist: FIND_LOAD_OUTPUT_ALLOWLIST,
    auditAction: "mcp.find_load",
    // Mirrors GET /api/loads: dispatchers may read organization load rows,
    // while driver/readonly access needs a narrower own-load projection that
    // this tool does not provide.
    minRole: ["owner", "admin", "dispatcher", "accountant"],
    acceptsFreeText: true,
    handler: async ({ reference }, context) => {
      const asOf = new Date();
      return context.read(async ({ searchLoadCandidates }) => {
        const result = await searchLoadCandidates(reference);
        return listEnvelope({
          items: result.loads.map((load) =>
            shapeFindLoadCandidate(load, reference)
          ),
          totalCount: result.totalCount,
          totals: { candidateCount: result.totalCount },
          asOf,
          deepLink: mcpDeepLink("/dispatch"),
          allowlist: FIND_LOAD_OUTPUT_ALLOWLIST,
        });
      });
    },
  });
}
