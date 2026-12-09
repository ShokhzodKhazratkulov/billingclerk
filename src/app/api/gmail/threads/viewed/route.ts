import { NextRequest, NextResponse } from "next/server";
import { viewGmailThread } from "@/lib/gmail/thread-state";
import {
  gmailConnectionIdSchema,
  gmailResourceIdSchema,
} from "@/lib/gmail/validation";
import { captureError } from "@/lib/observe";
import { requireOrgSession } from "@/lib/require-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  const body = await request.json().catch(() => null);
  const connectionId = gmailConnectionIdSchema.safeParse(body?.connectionId);
  const threadId = gmailResourceIdSchema.safeParse(body?.threadId);
  if (!connectionId.success || !threadId.success) {
    return NextResponse.json({ error: "Invalid Gmail thread" }, { status: 400 });
  }
  try {
    const result = await viewGmailThread(org, {
      connectionId: connectionId.data,
      threadId: threadId.data,
    });
    if (!result.ok) {
      return NextResponse.json(
        {
          error:
            result.code === "not_found"
              ? "Gmail thread not found"
              : result.code === "forbidden"
                ? "Forbidden"
                : "Invalid Gmail thread",
        },
        { status: result.status }
      );
    }
    return NextResponse.json(result.value);
  } catch (error) {
    captureError(error, {
      scope: "api.gmail.threads.viewed.POST",
      extra: {
        orgId: org.orgId,
        connectionId: connectionId.data,
        threadId: threadId.data,
      },
    });
    return NextResponse.json(
      { error: "Failed to mark Gmail thread as read" },
      { status: 502 }
    );
  }
}
