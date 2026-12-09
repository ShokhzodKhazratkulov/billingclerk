import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { requireGmailConnectionAccess } from "@/lib/gmail/access";
import { listGmailLabels } from "@/lib/gmail/messages";
import { gmailConnectionIdSchema } from "@/lib/gmail/validation";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  const connectionId = gmailConnectionIdSchema.safeParse(
    request.nextUrl.searchParams.get("connectionId")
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

  try {
    return NextResponse.json(
      await listGmailLabels(org.orgId, connectionId.data)
    );
  } catch (error) {
    captureError(error, {
      scope: "api.gmail.labels.GET",
      extra: { orgId: org.orgId, connectionId: connectionId.data },
    });
    return NextResponse.json({ error: "Failed to load Gmail labels" }, { status: 502 });
  }
}
