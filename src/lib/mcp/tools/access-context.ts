import { z } from "zod";
import {
  detailEnvelope,
  mcpDeepLink,
  wrapUntrustedContent,
} from "@/lib/mcp/envelope";
import { mcpAccessLevelForCapabilities } from "@/lib/mcp/capabilities";
import { defineMcpTool } from "@/lib/mcp/tool-definition";

const inputSchema = z.object({}).strict();

export const ACCESS_CONTEXT_OUTPUT_ALLOWLIST = [
  "item.organizationId",
  "item.organizationName",
  "item.membershipId",
  "item.role",
  "item.accessLevel",
  "item.boundary",
  "asOf",
  "deepLink",
] as const;

/**
 * Tell an MCP client which live TMS identity it is acting as. Haulspan stores
 * the role as a key on the per-organization membership row, not as a separate
 * role record; `membershipId` is therefore the stable role-membership identity
 * and `role` is its live permission key.
 */
export function createGetAccessContextTool() {
  return defineMcpTool({
    name: "get_access_context",
    title: "Get Haulspan TMS access context",
    kind: "detail",
    description:
      "Return the exact Haulspan organization, membership, live role, and selected connector access level that bound this session.",
    inputSchema,
    outputAllowlist: ACCESS_CONTEXT_OUTPUT_ALLOWLIST,
    auditAction: "mcp.get_access_context",
    minRole: ["owner", "admin", "dispatcher", "accountant", "driver", "readonly"],
    acceptsFreeText: false,
    handler: async (_input, context) => {
      const asOf = new Date();
      return context.read(async () =>
        detailEnvelope({
          item: {
            organizationId: context.session.orgId,
            organizationName: wrapUntrustedContent(
              context.session.organizationName
            ),
            membershipId: context.session.membershipId,
            role: context.session.role,
            accessLevel: mcpAccessLevelForCapabilities(
              context.session.capabilities
            ),
            boundary:
              "Only role-allowed Haulspan TMS tools in this organization. Membership, role, and grant are revalidated on every request.",
          },
          asOf,
          deepLink: mcpDeepLink("/settings?section=mcp"),
          allowlist: ACCESS_CONTEXT_OUTPUT_ALLOWLIST,
        })
      );
    },
  });
}
