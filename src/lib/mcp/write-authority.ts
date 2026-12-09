import "server-only";

import type { Prisma } from "@prisma/client";
import type { McpMutationCapability } from "./capabilities";
import type { McpSession } from "./session";

export type McpGrantWriteLock =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "grant_revoked_or_changed" };

/**
 * Linearize an MCP effect against revocation of the exact immutable consent
 * generation. `resolveMcpSession` is a necessary entry check, but a revoke may
 * commit after it returns and before a write begins. Both paths contend on this
 * same McpGrant row: revoke-first makes this predicate re-read and return no row;
 * effect-first holds the lock until its transaction commits, then revoke wins.
 */
export async function lockMcpGrantForCapability(
  tx: Prisma.TransactionClient,
  actor: Pick<McpSession, "userId" | "orgId" | "clientId" | "grantId">,
  capability: McpMutationCapability
): Promise<McpGrantWriteLock> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "McpGrant"
    WHERE "id" = ${actor.grantId}
      AND "userId" = ${actor.userId}
      AND "orgId" = ${actor.orgId}
      AND "clientId" = ${actor.clientId}
      AND "revokedAt" IS NULL
      AND (
        "capabilities" @> ARRAY[${capability}]::TEXT[]
        OR (
          ${capability} = 'propose'
          AND "capabilities" @> ARRAY['write']::TEXT[]
        )
      )
    FOR UPDATE
  `;
  return rows.length === 1
    ? { ok: true }
    : { ok: false, reason: "grant_revoked_or_changed" };
}

/** Compatibility boundary used by the canonical Inbox executor. */
export function lockMcpGrantForWrite(
  tx: Prisma.TransactionClient,
  actor: Pick<McpSession, "userId" | "orgId" | "clientId" | "grantId">
): Promise<McpGrantWriteLock> {
  return lockMcpGrantForCapability(tx, actor, "write");
}

export type McpWriteAuthorityLock =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason:
        | "grant_revoked_or_changed"
        | "membership_inactive"
        | "membership_role_changed";
    };

/**
 * Full linearization for an MCP mutation that does not go through the Inbox
 * executor. Lock order is grant → membership, the same order the executor uses.
 * Exact role equality intentionally fails safe: the next request resolves the
 * new role and reruns the tool's declared min-role gate.
 */
export async function lockMcpMutationAuthority(
  tx: Prisma.TransactionClient,
  actor: Pick<McpSession, "userId" | "orgId" | "role" | "clientId" | "grantId">,
  capability: McpMutationCapability
): Promise<McpWriteAuthorityLock> {
  const grant = await lockMcpGrantForCapability(tx, actor, capability);
  if (!grant.ok) return grant;

  const memberships = await tx.$queryRaw<Array<{ role: string; status: string }>>`
    SELECT "role", "status"
    FROM "UserOrganization"
    WHERE "orgId" = ${actor.orgId} AND "userId" = ${actor.userId}
    FOR UPDATE
  `;
  const membership = memberships[0];
  if (!membership || membership.status !== "active") {
    return { ok: false, reason: "membership_inactive" };
  }
  if (membership.role !== actor.role) {
    return { ok: false, reason: "membership_role_changed" };
  }
  return { ok: true };
}

export function lockMcpWriteAuthority(
  tx: Prisma.TransactionClient,
  actor: Pick<McpSession, "userId" | "orgId" | "role" | "clientId" | "grantId">
): Promise<McpWriteAuthorityLock> {
  return lockMcpMutationAuthority(tx, actor, "write");
}
