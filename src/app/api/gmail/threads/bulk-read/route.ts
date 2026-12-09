import { NextRequest, NextResponse } from "next/server";
import { bulkMarkGmailThreadsRead } from "@/lib/gmail/thread-state";
import { gmailConnectionIdSchema } from "@/lib/gmail/validation";
import { captureError } from "@/lib/observe";
import { requireOrgSession } from "@/lib/require-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  const body = await request.json().catch(() => null);
  const connectionId = gmailConnectionIdSchema.safeParse(body?.connectionId);
  if (
    !connectionId.success ||
    !Array.isArray(body?.threadIds) ||
    !body.threadIds.every((value: unknown) => typeof value === "string")
  ) {
    return NextResponse.json({ error: "Invalid Gmail threads" }, { status: 400 });
  }
  try {
    const result = await bulkMarkGmailThreadsRead(org, {
      connectionId: connectionId.data,
      threadIds: body.threadIds,
    });
    if (!result.ok) {
      return NextResponse.json(
        {
          error:
            result.code === "not_found"
              ? "Gmail account not found"
              : result.code === "forbidden"
                ? "Forbidden"
                : "Invalid Gmail threads",
        },
        { status: result.status }
      );
    }
    return NextResponse.json(result.value);
  } catch (error) {
    captureError(error, {
      scope: "api.gmail.threads.bulk-read.POST",
      extra: {
        orgId: org.orgId,
        connectionId: connectionId.data,
        threadCount: body.threadIds.length,
      },
    });
    return NextResponse.json(
      { error: "Failed to mark Gmail threads as read" },
      { status: 502 }
    );
  }
}
