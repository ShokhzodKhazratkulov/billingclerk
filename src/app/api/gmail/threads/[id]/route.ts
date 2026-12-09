import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { requireGmailConnectionAccess } from "@/lib/gmail/access";
import { getGmailThread } from "@/lib/gmail/messages";
import { listGmailThreadReadReceipts } from "@/lib/gmail/read-state";
import {
  gmailConnectionIdSchema,
  gmailResourceIdSchema,
} from "@/lib/gmail/validation";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  const connectionId = gmailConnectionIdSchema.safeParse(
    request.nextUrl.searchParams.get("connectionId")
  );
  if (!connectionId.success) {
    return NextResponse.json({ error: "Invalid Gmail connection" }, { status: 400 });
  }
  const resourceId = gmailResourceIdSchema.safeParse((await params).id);
  if (!resourceId.success) {
    return NextResponse.json({ error: "Invalid Gmail thread" }, { status: 400 });
  }
  const access = await requireGmailConnectionAccess(
    org,
    connectionId.data,
    "view"
  );
  if (!access.ok) {
    return NextResponse.json(
      { error: access.code === "not_found" ? "Gmail account not found" : "Forbidden" },
      { status: access.status }
    );
  }

  try {
    const [thread, receipts] = await Promise.all([
      getGmailThread(org.orgId, connectionId.data, resourceId.data),
      listGmailThreadReadReceipts(org, {
        connectionId: connectionId.data,
        threadId: resourceId.data,
      }),
    ]);
    if (!receipts.ok) {
      return NextResponse.json(
        { error: receipts.code === "forbidden" ? "Forbidden" : "Gmail thread not found" },
        { status: receipts.status }
      );
    }
    const byMessage = new Map<string, typeof receipts.value>();
    for (const receipt of receipts.value) {
      const existing = byMessage.get(receipt.gmailMessageId) ?? [];
      existing.push(receipt);
      byMessage.set(receipt.gmailMessageId, existing);
    }
    return NextResponse.json({
      ...thread,
      messages: thread.messages.map((message) => ({
        ...message,
        readBy: (byMessage.get(message.id) ?? []).map((receipt) => ({
          userId: receipt.userId,
          name: receipt.userName,
          email: receipt.userEmail,
          readAt: receipt.readAt,
        })),
      })),
    });
  } catch (error) {
    captureError(error, {
      scope: "api.gmail.thread.GET",
      extra: {
        orgId: org.orgId,
        connectionId: connectionId.data,
        gmailThreadId: resourceId.data,
      },
    });
    return NextResponse.json({ error: "Failed to load Gmail thread" }, { status: 502 });
  }
}
