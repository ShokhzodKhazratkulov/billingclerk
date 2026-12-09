import type { OAuthAccessToken } from "better-auth/plugins";
import prisma from "@/lib/db";
import type { Role } from "@/lib/require-role";
import { ORG_ROLES } from "@/lib/validation";
import { mcpDeepLink } from "./envelope";
import {
  mcpGrantCapabilities,
  type McpCapability,
  type McpMutationCapability,
} from "./capabilities";
import { HAULSPAN_IDENTITY } from "@/brand/identity";

const ROLES = new Set<string>(ORG_ROLES);

export interface McpSession {
  userId: string;
  email: string;
  orgId: string;
  organizationName: string;
  /** Stable per-organization membership identity (the role lives on this row). */
  membershipId: string;
  role: Role;
  clientId: string;
  grantId: string;
  /**
   * The live grant's effective capability set, read fresh on every call (same
   * re-check discipline as membership/role below). "read" is implicit for
   * every grant; `propose` and `write` reflect the owner's selected consent
   * level. `full_inbox_v1` is the frozen high-risk Inbox action set; it does
   * not imply account or settings administration (see capabilities.ts).
   */
  capabilities: McpCapability[];
}

export interface McpSessionError {
  ok: false;
  code:
    | "token_generation_missing"
    | "client_disabled"
    | "grant_not_found"
    | "membership_inactive"
    | "invalid_role"
    | "grant_revoked";
  message: string;
}

export function isMcpSessionError(
  value: McpSession | McpSessionError
): value is McpSessionError {
  return "ok" in value && value.ok === false;
}

/**
 * Bind a bearer token to its consent-time organization. The grant lookup is
 * deliberately bootstrap-global; every business read still enters withOrg.
 */
export async function resolveMcpSession(
  token: OAuthAccessToken & { mcpGrantId?: unknown }
): Promise<McpSession | McpSessionError> {
  if (typeof token.mcpGrantId !== "string" || token.mcpGrantId.length === 0) {
    return {
      ok: false,
      code: "token_generation_missing",
      message: "This token is not bound to an organization grant.",
    };
  }

  const [grant, client] = await Promise.all([
    prisma.mcpGrant.findFirst({
      where: {
        id: token.mcpGrantId,
        userId: token.userId,
        clientId: token.clientId,
        revokedAt: null,
      },
      select: { id: true, orgId: true, capabilities: true },
    }),
    prisma.oauthApplication.findUnique({
      where: { clientId: token.clientId },
      select: { disabled: true },
    }),
  ]);
  if (!grant) {
    return {
      ok: false,
      code: "grant_not_found",
      message: "This connector has no active organization grant.",
    };
  }
  if (!client || client.disabled) {
    return {
      ok: false,
      code: "client_disabled",
      message: "This OAuth client is disabled or no longer registered.",
    };
  }

  // Re-read membership and role on every call. Removal, suspension, and role
  // downgrade therefore take effect without waiting for token expiry.
  const membership = await prisma.userOrganization.findFirst({
    where: {
      userId: token.userId,
      orgId: grant.orgId,
      status: "active",
    },
    select: {
      id: true,
      role: true,
      user: { select: { email: true } },
      org: { select: { name: true } },
    },
  });
  if (!membership) {
    return {
      ok: false,
      code: "membership_inactive",
      message: "Your organization membership is no longer active.",
    };
  }
  if (!ROLES.has(membership.role)) {
    return {
      ok: false,
      code: "invalid_role",
      message: "Your organization role is not recognized.",
    };
  }

  // A concurrent revoke must not be overwritten by this activity stamp.
  const touched = await prisma.mcpGrant.updateMany({
    where: { id: grant.id, revokedAt: null },
    data: { lastUsedAt: new Date() },
  });
  if (touched.count !== 1) {
    return {
      ok: false,
      code: "grant_revoked",
      message: "This connector grant was revoked.",
    };
  }

  return {
    userId: token.userId,
    email: membership.user.email,
    orgId: grant.orgId,
    organizationName: membership.org.name,
    membershipId: membership.id,
    role: membership.role as Role,
    clientId: token.clientId,
    grantId: grant.id,
    capabilities: mcpGrantCapabilities(grant.capabilities),
  };
}

export interface McpCapabilityRefusal extends Record<string, unknown> {
  ok: false;
  error: {
    code: "proposal_capability_required" | "write_capability_required";
    message: string;
    requiredCapability: McpMutationCapability;
  };
  asOf: string;
  deepLink: string;
}

export type McpWriteCapabilityRefusal = McpCapabilityRefusal;

/**
 * Compatibility wrapper for the operational tier. The shared enforcement
 * point below is also used for proposal-only tools; every mutation passes it
 * both at registry dispatch and again inside its transaction context.
 */
export function requireMcpWriteCapability(
  session: Pick<McpSession, "capabilities">,
  now: () => Date = () => new Date()
): McpWriteCapabilityRefusal | null {
  return requireMcpMutationCapability(session, "write", now);
}

export function requireMcpMutationCapability(
  session: Pick<McpSession, "capabilities">,
  capability: McpMutationCapability,
  now: () => Date = () => new Date()
): McpCapabilityRefusal | null {
  if (session.capabilities.includes(capability)) return null;
  const proposalOnly = capability === "propose";
  return {
    ok: false,
    error: {
      code: proposalOnly
        ? "proposal_capability_required"
        : "write_capability_required",
      message: proposalOnly
        ? `This connector cannot create proposals in ${HAULSPAN_IDENTITY.masterBrand}. Reconnect it and choose View + proposals, Limited actions, or Full TMS actions.`
        : `This connector cannot run operational actions in ${HAULSPAN_IDENTITY.masterBrand}. Reconnect it and choose Limited actions or Full TMS actions.`,
      requiredCapability: capability,
    },
    asOf: now().toISOString(),
    deepLink: mcpDeepLink("/settings?section=mcp"),
  };
}
