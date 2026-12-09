/**
 * Owner/admin maintenance boundary for legacy source-email links.
 *
 * Thin route: role -> mailbox capability -> bounded rate limit -> validated
 * input -> exact-byte backfill service -> audit. The service never changes a
 * payment amount, match state, invoice, load, or Inbox decision.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/require-role";
import { requireGmailConnectionAccess } from "@/lib/gmail/access";
import { backfillGmailDocumentSources } from "@/lib/gmail/document-source";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { captureError } from "@/lib/observe";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const requestSchema = z.object({
  connectionId: z.string().trim().min(1).max(200),
  cursor: z.string().trim().min(1).max(200).nullish(),
}).strict();

export async function POST(request: NextRequest) {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  const parsed = requestSchema.safeParse(
    await request.json().catch(() => ({}))
  );
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid Gmail source-link repair" }, { status: 400 });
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
    const result = await backfillGmailDocumentSources({
      orgId: org.orgId,
      connectionId: parsed.data.connectionId,
      cursor: parsed.data.cursor ?? null,
      now: new Date(),
    });
    try {
      await withOrg(org.orgId, (tx) =>
        logAction(
          org,
          {
            action: "gmail.source-links.backfill",
            entityType: "GmailConnection",
            entityId: parsed.data.connectionId,
            changes: {
              after: {
                scanned: result.scanned,
                linked: result.linked,
                notFound: result.notFound,
                failed: result.failed,
                hasMore: result.hasMore,
                remainingUnlinked: result.remainingUnlinked,
              },
            },
            route: "POST /api/gmail/source-links/backfill",
          },
          tx
        )
      );
    } catch (auditError) {
      captureError(auditError, {
        scope: "api.gmail.source-links.backfill.audit",
        extra: { orgId: org.orgId },
      });
    }
    return NextResponse.json(result);
  } catch (error) {
    captureError(error, {
      scope: "api.gmail.source-links.backfill.POST",
      extra: { orgId: org.orgId },
    });
    return NextResponse.json(
      { error: "Gmail source-link repair failed" },
      { status: 502 }
    );
  }
}
