import prisma from "@/lib/db";
import { captureError } from "@/lib/observe";
import { mcpGrantCapabilities } from "./capabilities";
import type { McpGrantSummary } from "./connection-display";

export type { McpGrantSummary };

/**
 * Post-hoc audit needs the same fact consent needs: where this connector's
 * codes were sent. It is read from McpAuthorizationCode, not from the client's
 * currently registered redirect URLs, because that row is EVIDENCE rather than
 * a claim:
 *   - It is the exact URI the code was bound to at consent time, written in the
 *     same transaction as the grant (see acceptMcpConsent). OauthApplication
 *     .redirectUrls is the client's current self-registration, holds up to ten
 *     comma-delimited values, and can be re-registered afterwards — precisely
 *     what an attacker would edit to launder a grant the owner is inspecting.
 *   - McpGrant.clientId is deliberately scalar so deleting an OAuth client does
 *     not cascade away grant evidence, so a live grant can legitimately outlive
 *     its OauthApplication row and a join there would warn on a healthy grant.
 * Rows survive token exchange (it only stamps exchangeClaimedAt) and are
 * deleted only by revocation, which also drops the grant out of this list.
 * Newest first: re-consent binds a fresh code, so the latest row is where codes
 * go today. No schema change is required — this is a plain relation read.
 */
export async function listLiveMcpGrants(userId: string): Promise<McpGrantSummary[]> {
  const grants = await prisma.mcpGrant.findMany({
    where: { userId, revokedAt: null },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      clientId: true,
      clientName: true,
      orgId: true,
      createdAt: true,
      lastUsedAt: true,
      capabilities: true,
      org: { select: { name: true } },
      authorizationCodes: {
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        // NOT take:1. Re-consent with the exact same capability set reuses the
        // grant (acceptMcpConsent) without deleting its prior access tokens;
        // any wider OR narrower selection revokes it and mints a new one
        // (plan §14 rule 13 — a grant's capabilities are immutable, so there is
        // no in-place upgrade). A client may also register up to ten redirect
        // URIs — so one grant can hold codes bound to several origins,
        // each with a still-refreshable token generation behind it. Taking only
        // the newest would render the one destination an owner opened this
        // screen to find as though it were the only one. Bounded rather than
        // unbounded: a grant accumulates one code per consent, so 25 covers any
        // realistic history while keeping the row count predictable.
        take: 25,
        select: { redirectUri: true },
      },
    },
  });
  const memberships = grants.length
    ? await prisma.userOrganization.findMany({
        where: {
          userId,
          orgId: { in: [...new Set(grants.map((grant) => grant.orgId))] },
          status: "active",
        },
        select: { id: true, orgId: true, role: true },
      })
    : [];
  const membershipByOrg = new Map(
    memberships.map((membership) => [membership.orgId, membership])
  );
  return grants.map((grant) => ({
    id: grant.id,
    clientId: grant.clientId,
    clientName: grant.clientName,
    orgId: grant.orgId,
    orgName: grant.org.name,
    membershipId: membershipByOrg.get(grant.orgId)?.id ?? null,
    role: membershipByOrg.get(grant.orgId)?.role ?? null,
    createdAt: grant.createdAt.toISOString(),
    lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
    // Effective set, never the raw column: a pre-migration/corrupted row
    // defaults to read-only rather than rendering an unrecognized value.
    capabilities: mcpGrantCapabilities(grant.capabilities),
    // Distinct, newest-first. Always an array (empty, never absent): the UI
    // must show an unknown destination as a warning, never as a blank row.
    redirectUris: [
      ...new Set(grant.authorizationCodes.map((code) => code.redirectUri).filter(Boolean)),
    ],
  }));
}

/** Refresh-token replay means the generation may be stolen: kill the family. */
export async function revokeCompromisedMcpGrant(grantId: string) {
  return prisma.$transaction(async (tx) => {
    const grant = await tx.mcpGrant.findUnique({
      where: { id: grantId },
      select: {
        id: true,
        userId: true,
        clientId: true,
        orgId: true,
        revokedAt: true,
      },
    });
    if (!grant) return null;

    const revokedAt = grant.revokedAt ?? new Date();
    const revoked = await tx.mcpGrant.updateMany({
      where: { id: grant.id, revokedAt: null },
      data: { revokedAt },
    });
    // Exact generation scope prevents an old, already-revoked credential from
    // killing a later re-consent generation for the same client.
    await tx.oauthAccessToken.deleteMany({ where: { mcpGrantId: grant.id } });
    await tx.mcpAuthorizationCode.deleteMany({ where: { mcpGrantId: grant.id } });
    if (revoked.count === 1) {
      await tx.oauthConsent.deleteMany({
        where: { userId: grant.userId, clientId: grant.clientId },
      });
    }
    return { ...grant, revokedAt, newlyRevoked: revoked.count === 1 };
  });
}

/** Revoke a replayed credential family and emit one signal for the winner. */
export async function revokeReplayedMcpCredentialFamily(
  grantId: string,
  kind: "authorization-code" | "refresh-token"
): Promise<void> {
  const revoked = await revokeCompromisedMcpGrant(grantId);
  if (revoked?.newlyRevoked) {
    captureError(new Error(`MCP ${kind} replay detected`), {
      scope: `better-auth.mcp.${kind}-replay`,
      extra: { grantId, kind },
    });
  }
}

/** Revoke our grant and every live/refreshable OAuth credential atomically. */
export async function revokeMcpGrant(userId: string, grantId: string) {
  return prisma.$transaction(async (tx) => {
    const grant = await tx.mcpGrant.findFirst({
      where: { id: grantId, userId },
      select: { id: true, orgId: true, clientId: true, revokedAt: true },
    });
    if (!grant) return null;
    // DELETE is idempotent. A client retry after a committed-but-lost response
    // must confirm the secure terminal state instead of reporting a false 404.
    if (grant.revokedAt) {
      // Also repair any exact-generation residue left by an interrupted/older
      // revoke. Do not delete user/client consent here: a later generation may
      // already have been granted for the same client.
      await tx.oauthAccessToken.deleteMany({ where: { mcpGrantId: grant.id } });
      await tx.mcpAuthorizationCode.deleteMany({ where: { mcpGrantId: grant.id } });
      return { ...grant, alreadyRevoked: true as const };
    }

    const revokedAt = new Date();
    const revoked = await tx.mcpGrant.updateMany({
      where: { id: grant.id, userId, revokedAt: null },
      data: { revokedAt },
    });
    if (revoked.count !== 1) {
      const raced = await tx.mcpGrant.findFirst({
        where: { id: grant.id, userId },
        select: { id: true, orgId: true, clientId: true, revokedAt: true },
      });
      return raced?.revokedAt
        ? { ...raced, alreadyRevoked: true as const }
        : null;
    }

    // Access-token deletion is load-bearing: it kills both current bearer
    // access and refreshability now. Consent deletion is lifecycle hygiene;
    // amendment A1 is what guarantees reconnect always re-enters consent.
    await tx.oauthAccessToken.deleteMany({
      where: { userId, clientId: grant.clientId },
    });
    await tx.mcpAuthorizationCode.deleteMany({ where: { mcpGrantId: grant.id } });
    await tx.oauthConsent.deleteMany({
      where: { userId, clientId: grant.clientId },
    });

    return { ...grant, revokedAt, alreadyRevoked: false as const };
  });
}
