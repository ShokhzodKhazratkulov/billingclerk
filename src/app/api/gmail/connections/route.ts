/**
 * List this organization's connected Gmail mailboxes. Returns non-secret facts
 * only; tokens never leave src/lib/gmail/client.ts.
 */
import { NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { canUseGmailConnection } from "@/lib/gmail/access";
import {
  GMAIL_CONNECTION_STATUSES,
  type GmailConnectionSummary,
} from "@/lib/gmail/types";
import { isGmailConfigured } from "@/lib/gmail/client";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;

  try {
    const { rows, failedGroups } = await withOrg(org.orgId, async (tx) => {
      const connectionRows = await tx.gmailConnection.findMany({
        where: {
          orgId: org.orgId,
          status: {
            in: [
              GMAIL_CONNECTION_STATUSES.CONNECTING,
              GMAIL_CONNECTION_STATUSES.ACTIVE,
              GMAIL_CONNECTION_STATUSES.REAUTH_REQUIRED,
              GMAIL_CONNECTION_STATUSES.ERROR,
            ],
          },
        },
        orderBy: [{ status: "asc" }, { createdAt: "asc" }],
        select: {
          id: true,
          orgId: true,
          emailAddress: true,
          status: true,
          scopes: true,
          lastSyncAt: true,
          lastErrorCode: true,
          lastErrorAt: true,
          createdAt: true,
          connectedByUserId: true,
          accessMode: true,
          settingsVersion: true,
          signatureHtml: true,
          signatureText: true,
          signatureEnabled: true,
          signatureOnNew: true,
          signatureOnReply: true,
          sendConfirmationMode: true,
          replyCcMode: true,
          inboxGrants: {
            select: { role: true, userId: true },
          },
        },
      });
      const connectionIds = connectionRows.map((row) => row.id);
      const classificationGroups =
        connectionIds.length === 0
          ? []
          : await tx.gmailClassification.groupBy({
              by: ["gmailConnectionId"],
              where: {
                orgId: org.orgId,
                gmailConnectionId: { in: connectionIds },
                status: "Failed",
              },
              _count: { _all: true },
            });
      return {
        rows: connectionRows,
        failedGroups: classificationGroups,
      };
    });
    const failedCountByConnection = new Map(
      failedGroups.map((group) => [
        group.gmailConnectionId,
        group._count._all,
      ])
    );
    const connections: GmailConnectionSummary[] = rows
      .map((row) => {
        const policy = {
          ...row,
          accessMode: row.accessMode as GmailConnectionSummary["accessMode"],
        };
        const canView = canUseGmailConnection(org, policy, "view");
        const canSend = canUseGmailConnection(org, policy, "send");
        const canManage = canUseGmailConnection(org, policy, "manage");
        return {
          id: row.id,
          emailAddress: row.emailAddress,
          status: row.status as GmailConnectionSummary["status"],
          scopes: row.scopes.split(/\s+/).filter(Boolean),
          signatureEnabled: row.signatureEnabled,
          signatureOnNew: row.signatureOnNew,
          signatureOnReply: row.signatureOnReply,
          sendConfirmationMode:
            row.sendConfirmationMode as GmailConnectionSummary["sendConfirmationMode"],
          replyCcMode:
            row.replyCcMode as GmailConnectionSummary["replyCcMode"],
          lastSyncAt: row.lastSyncAt?.toISOString() ?? null,
          lastErrorCode: row.lastErrorCode,
          lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
          failedClassificationCount:
            failedCountByConnection.get(row.id) ?? 0,
          connectedAt: row.createdAt.toISOString(),
          accessMode: policy.accessMode,
          canView,
          canSend,
          canManage,
        };
      })
      .filter((connection) => connection.canView || connection.canManage);
    return NextResponse.json({
      configured: isGmailConfigured(),
      connections,
    });
  } catch (error) {
    captureError(error, {
      scope: "api.gmail.connections.GET",
      extra: { orgId: org.orgId },
    });
    return NextResponse.json(
      { error: "Failed to load Gmail connections" },
      { status: 500 }
    );
  }
}
