import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { requireGmailConnectionAccess } from "@/lib/gmail/access";
import { GMAIL_INPUT_LIMITS } from "@/lib/gmail/types";
import { listGmailThreads } from "@/lib/gmail/messages";
import { gmailConnectionIdSchema } from "@/lib/gmail/validation";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;

  const params = request.nextUrl.searchParams;
  const connectionId = gmailConnectionIdSchema.safeParse(
    params.get("connectionId")
  );
  if (!connectionId.success) {
    return NextResponse.json({ error: "Invalid Gmail connection" }, { status: 400 });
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
  const query =
    params.get("q")?.trim().slice(0, GMAIL_INPUT_LIMITS.searchQuery) ||
    undefined;
  const labelId =
    params.get("labelId")?.trim().slice(0, GMAIL_INPUT_LIMITS.labelId) ||
    undefined;
  const pageToken =
    params.get("pageToken")?.trim().slice(0, GMAIL_INPUT_LIMITS.pageToken) ||
    undefined;

  try {
    return NextResponse.json(
      await listGmailThreads({
        orgId: org.orgId,
        connectionId: connectionId.data,
        query,
        labelId,
        pageToken,
      })
    );
  } catch (error) {
    captureError(error, {
      scope: "api.gmail.threads.GET",
      extra: { orgId: org.orgId, connectionId: connectionId.data },
    });
    return NextResponse.json({ error: "Failed to load Gmail threads" }, { status: 502 });
  }
}
