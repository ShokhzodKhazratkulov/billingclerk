/**
 * RLS-safe Gmail Pub/Sub mailbox resolver.
 *
 * Pub/Sub identifies a mailbox by email address before the tenant is known.
 * A locked-down SECURITY DEFINER function performs one indexed HMAC lookup in
 * the global bootstrap route table and exposes only opaque org/connection IDs.
 * The selected GmailConnection is then re-read under that organization's RLS
 * GUC before any mailbox content is touched. There is no org enumeration or
 * single-org fallback.
 */
import "server-only";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { GMAIL_CONNECTION_STATUSES } from "@/lib/gmail/types";

interface GmailPushRouteTarget {
  orgId: string;
  connectionId: string;
}

export interface GmailResolvedPushConnection {
  orgId: string;
  connectionId: string;
  emailAddress: string;
  historyId: string | null;
}

function normalizedEmail(value: string): string | null {
  const normalized = value.trim().toLowerCase();
  if (
    !normalized ||
    normalized.length > 320 ||
    normalized.includes("\r") ||
    normalized.includes("\n") ||
    normalized.indexOf("@") <= 0 ||
    normalized.lastIndexOf("@") !== normalized.indexOf("@") ||
    normalized.endsWith("@")
  ) {
    return null;
  }
  return normalized;
}

export async function resolveGmailPushConnection(
  emailAddress: string
): Promise<GmailResolvedPushConnection | null> {
  const email = normalizedEmail(emailAddress);
  if (!email) return null;

  const targets = await prisma.$queryRaw<GmailPushRouteTarget[]>`
    SELECT "orgId", "connectionId"
    FROM public.resolve_gmail_push_route(${email})
  `;
  if (targets.length === 0) return null;
  if (targets.length !== 1) {
    // The route hash is a primary key, so this means the resolver or its DB
    // invariant was changed underneath us. Fail closed instead of choosing a
    // tenant and acknowledging someone else's notification.
    throw new Error("Ambiguous Gmail push route");
  }

  const target = targets[0];
  const connections = await withOrg(target.orgId, (tx) =>
    tx.gmailConnection.findMany({
      where: {
        id: target.connectionId,
        orgId: target.orgId,
        status: GMAIL_CONNECTION_STATUSES.ACTIVE,
      },
      select: {
        id: true,
        emailAddress: true,
        historyId: true,
      },
      take: 2,
    })
  );
  if (connections.length !== 1) {
    // A route is maintained transactionally by a DB trigger. A missing or
    // duplicate tenant row is corruption/stale infrastructure, not an
    // unmatched mailbox. Throw so Pub/Sub retries instead of losing the push.
    throw new Error("Gmail push route failed tenant verification");
  }
  const connection = connections[0];
  if (normalizedEmail(connection.emailAddress) !== email) {
    throw new Error("Gmail push route email mismatch");
  }

  return {
    orgId: target.orgId,
    connectionId: connection.id,
    emailAddress: connection.emailAddress,
    historyId: connection.historyId,
  };
}
