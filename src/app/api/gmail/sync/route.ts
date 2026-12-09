import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { requireGmailConnectionAccess } from "@/lib/gmail/access";
import { gmailSyncSchema } from "@/lib/gmail/validation";
import { syncGmailConnection } from "@/lib/gmail/sync";
import { captureError } from "@/lib/observe";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import {
  decodeGmailSyncContinuation,
  encodeGmailSyncContinuation,
  GmailSyncContinuationError,
} from "@/lib/gmail/sync-continuation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  const parsed = gmailSyncSchema.safeParse(
    await request.json().catch(() => ({}))
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid Gmail sync" },
      { status: 400 }
    );
  }
  const access = await requireGmailConnectionAccess(
    org,
    parsed.data.connectionId,
    "sync"
  );
  if (!access.ok) {
    return NextResponse.json(
      { error: access.code === "not_found" ? "Gmail account not found" : "Forbidden" },
      { status: access.status }
    );
  }
  const limited = await checkRateLimit("gmailSync", org.orgId);
  if (!limited.ok) return rateLimitedResponse(limited);

  try {
    const binding = {
      orgId: org.orgId,
      connectionId: parsed.data.connectionId,
      from: parsed.data.from,
      to: parsed.data.to,
    };
    const continuation = parsed.data.continuation
      ? decodeGmailSyncContinuation(parsed.data.continuation, binding)
      : undefined;
    const { nextCursor, ...result } = await syncGmailConnection(
      org.orgId,
      parsed.data.connectionId,
      {
        from: parsed.data.from,
        to: parsed.data.to,
        continuation,
      }
    );
    try {
      await withOrg(org.orgId, (tx) =>
        logAction(
          org,
          {
            action: "gmail.sync.manual",
            entityType: "GmailConnection",
            entityId: parsed.data.connectionId,
            changes: {
              after: {
                scanned: result.scanned,
                classified: result.classified,
                review: result.review,
                skipped: result.skipped,
                failed: result.failed,
                hasMore: result.hasMore,
              },
            },
            route: "POST /api/gmail/sync",
          },
          tx
        )
      );
    } catch (auditError) {
      captureError(auditError, {
        scope: "api.gmail.sync.POST.audit",
        extra: { orgId: org.orgId, connectionId: parsed.data.connectionId },
      });
    }
    return NextResponse.json({
      ...result,
      continuation: nextCursor
        ? encodeGmailSyncContinuation(binding, nextCursor)
        : null,
    });
  } catch (error) {
    if (error instanceof GmailSyncContinuationError) {
      return NextResponse.json(
        { error: "Invalid Gmail sync continuation" },
        { status: 400 }
      );
    }
    captureError(error, {
      scope: "api.gmail.sync.POST",
      extra: { orgId: org.orgId, connectionId: parsed.data.connectionId },
    });
    return NextResponse.json({ error: "Gmail sync failed" }, { status: 502 });
  }
}
