/**
 * Local Gmail read ledger.
 *
 * This records that a user viewed a message inside the TMS. It deliberately
 * does not claim to be a recipient read receipt and does not mutate Gmail's
 * global UNREAD label; the future route may perform that separate idempotent
 * provider mutation after recording the local fact.
 */
import "server-only";
import type { OrgSession } from "@/lib/require-auth";
import { withOrg } from "@/lib/with-org";
import { requireGmailConnectionAccess } from "@/lib/gmail/access";
import { gmailResourceIdSchema } from "@/lib/gmail/validation";
import { logAction } from "@/lib/audit";

export const MAX_GMAIL_READ_RECEIPTS_PER_CALL = 100;

export interface GmailReadReceiptSummary {
  gmailMessageId: string;
  userId: string;
  userName: string | null;
  userEmail: string;
  readAt: string;
}

export type GmailReadStateResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      status: 400 | 403 | 404;
      code: "invalid_input" | "forbidden" | "not_found";
    };

function validResourceId(value: string): boolean {
  return gmailResourceIdSchema.safeParse(value).success;
}

export async function recordGmailMessageReads(
  org: OrgSession,
  args: {
    connectionId: string;
    threadId: string;
    messageIds: string[];
    readAt?: Date;
  }
): Promise<GmailReadStateResult<{ created: number }>> {
  const messageIds = [...new Set(args.messageIds)];
  if (
    !validResourceId(args.threadId) ||
    messageIds.length === 0 ||
    messageIds.length > MAX_GMAIL_READ_RECEIPTS_PER_CALL ||
    messageIds.some((id) => !validResourceId(id)) ||
    (args.readAt !== undefined && Number.isNaN(args.readAt.getTime()))
  ) {
    return { ok: false, status: 400, code: "invalid_input" };
  }

  const access = await requireGmailConnectionAccess(
    org,
    args.connectionId,
    "view"
  );
  if (!access.ok) return access;

  const created = await withOrg(org.orgId, async (tx) => {
    const result = await tx.gmailMessageReadReceipt.createMany({
      data: messageIds.map((gmailMessageId) => ({
        orgId: org.orgId,
        gmailConnectionId: args.connectionId,
        gmailThreadId: args.threadId,
        gmailMessageId,
        userId: org.userId,
        ...(args.readAt ? { readAt: args.readAt } : {}),
      })),
      skipDuplicates: true,
    });
    if (result.count > 0) {
      await logAction(
        org,
        {
          action: "gmail.readReceipt.create",
          entityType: "GmailConnection",
          entityId: args.connectionId,
          changes: { after: { receiptsCreated: result.count } },
          route: "POST /api/gmail/threads/viewed",
        },
        tx
      );
    }
    return result;
  });
  return { ok: true, value: { created: created.count } };
}

export async function listGmailThreadReadReceipts(
  org: OrgSession,
  args: { connectionId: string; threadId: string }
): Promise<GmailReadStateResult<GmailReadReceiptSummary[]>> {
  if (!validResourceId(args.threadId)) {
    return { ok: false, status: 400, code: "invalid_input" };
  }
  const access = await requireGmailConnectionAccess(
    org,
    args.connectionId,
    "view"
  );
  if (!access.ok) return access;

  const rows = await withOrg(org.orgId, (tx) =>
    tx.gmailMessageReadReceipt.findMany({
      where: {
        orgId: org.orgId,
        gmailConnectionId: args.connectionId,
        gmailThreadId: args.threadId,
      },
      orderBy: [{ readAt: "asc" }, { id: "asc" }],
      select: {
        gmailMessageId: true,
        userId: true,
        readAt: true,
        membership: {
          select: {
            user: {
              select: { name: true, email: true },
            },
          },
        },
      },
    })
  );
  return {
    ok: true,
    value: rows.map((row) => ({
      gmailMessageId: row.gmailMessageId,
      userId: row.userId,
      userName: row.membership.user.name,
      userEmail: row.membership.user.email,
      readAt: row.readAt.toISOString(),
    })),
  };
}
