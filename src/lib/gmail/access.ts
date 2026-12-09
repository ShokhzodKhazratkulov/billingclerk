/**
 * Per-inbox Gmail authorization.
 *
 * Org membership establishes the tenant. This module then applies the mailbox's
 * own visibility policy, which is intentionally independent from coarse route
 * roles. In particular, owner/admin may manage a private mailbox without gaining
 * permission to read its content.
 */
import "server-only";
import type { OrgSession } from "@/lib/require-auth";
import { withOrg } from "@/lib/with-org";
import {
  GMAIL_CONNECTION_STATUSES,
  GMAIL_MANAGE_ROLES,
  GMAIL_SEND_CONFIRMATION_MODES,
  GMAIL_SEND_ROLES,
  GMAIL_VIEW_ROLES,
  type GmailSendConfirmationMode,
} from "@/lib/gmail/types";

export const GMAIL_ACCESS_MODES = [
  "Everyone",
  "Roles",
  "Users",
  "Private",
] as const;

export type GmailAccessMode = (typeof GMAIL_ACCESS_MODES)[number];
export type GmailAccessCapability = "view" | "send" | "manage" | "sync";

export interface GmailAuthorizedConnection {
  id: string;
  orgId: string;
  emailAddress: string;
  status: string;
  connectedByUserId: string;
  accessMode: GmailAccessMode;
  settingsVersion: number;
  signatureHtml: string | null;
  signatureText: string | null;
  signatureEnabled: boolean;
  sendConfirmationMode: GmailSendConfirmationMode;
}

export type GmailConnectionAccessResult =
  | { ok: true; connection: GmailAuthorizedConnection }
  | {
      ok: false;
      status: 403 | 404;
      code: "forbidden" | "not_found";
    };

interface GmailAccessGrant {
  role: string | null;
  userId: string | null;
}

interface GmailAccessPolicyConnection {
  accessMode: GmailAccessMode;
  connectedByUserId: string;
  inboxGrants: GmailAccessGrant[];
}

interface GmailAccessConnection
  extends GmailAuthorizedConnection,
    GmailAccessPolicyConnection {}

function isAccessMode(value: string): value is GmailAccessMode {
  return (GMAIL_ACCESS_MODES as readonly string[]).includes(value);
}

function isSendConfirmationMode(
  value: string
): value is GmailSendConfirmationMode {
  return (GMAIL_SEND_CONFIRMATION_MODES as readonly string[]).includes(value);
}

function roleAllowed(
  allowed: readonly string[],
  role: string
): boolean {
  return allowed.includes(role);
}

/** Pure policy evaluator, exported so the full access matrix stays pinned. */
export function canUseGmailConnection(
  org: OrgSession,
  connection: GmailAccessPolicyConnection,
  capability: GmailAccessCapability
): boolean {
  // A mailbox ACL can narrow office access, never expand it. This also revokes
  // legacy direct/private grants immediately when a member becomes a Driver.
  if (!roleAllowed(GMAIL_VIEW_ROLES, org.role)) return false;
  if (capability === "manage") {
    return roleAllowed(GMAIL_MANAGE_ROLES, org.role);
  }

  const mayView =
    connection.accessMode === "Everyone" ||
    (connection.accessMode === "Private" &&
      connection.connectedByUserId === org.userId) ||
    (connection.accessMode === "Roles" &&
      connection.inboxGrants.some((grant) => grant.role === org.role)) ||
    (connection.accessMode === "Users" &&
      connection.inboxGrants.some((grant) => grant.userId === org.userId));

  if (!mayView) return false;
  if (capability === "view") return true;
  if (capability === "sync") {
    return roleAllowed(GMAIL_MANAGE_ROLES, org.role);
  }
  return roleAllowed(GMAIL_SEND_ROLES, org.role);
}

/**
 * Resolve one non-revoked connection inside the caller's tenant and evaluate a
 * capability. Ordinary absence/denial is a discriminated result, not an
 * exception, so route handlers cannot accidentally turn a 403/404 into a 500.
 */
export async function requireGmailConnectionAccess(
  org: OrgSession,
  connectionId: string,
  capability: GmailAccessCapability
): Promise<GmailConnectionAccessResult> {
  const row = await withOrg(org.orgId, (tx) =>
    tx.gmailConnection.findFirst({
      where: {
        id: connectionId,
        orgId: org.orgId,
        // prisma-not-ok: GmailConnection.status is non-nullable.
        status: { not: GMAIL_CONNECTION_STATUSES.REVOKED },
      },
      select: {
        id: true,
        orgId: true,
        emailAddress: true,
        status: true,
        connectedByUserId: true,
        accessMode: true,
        settingsVersion: true,
        signatureHtml: true,
        signatureText: true,
        signatureEnabled: true,
        sendConfirmationMode: true,
        inboxGrants: {
          select: { role: true, userId: true },
        },
      },
    })
  );

  if (!row) {
    return { ok: false, status: 404, code: "not_found" };
  }
  if (
    !isAccessMode(row.accessMode) ||
    !isSendConfirmationMode(row.sendConfirmationMode)
  ) {
    return { ok: false, status: 403, code: "forbidden" };
  }

  const connection: GmailAccessConnection = {
    ...row,
    accessMode: row.accessMode,
    sendConfirmationMode: row.sendConfirmationMode,
  };
  if (!canUseGmailConnection(org, connection, capability)) {
    return { ok: false, status: 403, code: "forbidden" };
  }

  return {
    ok: true,
    connection: {
      id: connection.id,
      orgId: connection.orgId,
      emailAddress: connection.emailAddress,
      status: connection.status,
      connectedByUserId: connection.connectedByUserId,
      accessMode: connection.accessMode,
      settingsVersion: connection.settingsVersion,
      signatureHtml: connection.signatureHtml,
      signatureText: connection.signatureText,
      signatureEnabled: connection.signatureEnabled,
      sendConfirmationMode: connection.sendConfirmationMode,
    },
  };
}
