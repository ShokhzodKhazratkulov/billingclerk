/**
 * GET /api/inbox/legacy-decisions?entityType=&entityId= — R13's one read-only
 * lookup into the R11 archive (docs/INBOX_CONTRACT.md §9 D9).
 *
 * THIN BY CONSTRUCTION: gate → parse → one read-service call → JSON. All the
 * cross-archive merge/sort logic lives in `src/lib/inbox/archive-reader.ts`.
 *
 * READ-ONLY (C-2): there is no `POST`/`PATCH` here, matching `/api/inbox/items`
 * — the archive it reads had its write grants revoked at the database, so a
 * mutation route here would be dead code at best.
 *
 * WHO MAY READ: `INBOX_VIEW_ROLES` — the same constant every other `/api/inbox`
 * read route gates on, so this lookup can never be reachable by a role the rest
 * of the inbox is not.
 */
import { NextRequest, NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { inboxViewRoles } from "@/lib/inbox/access";
import { getLegacyDecisionsForEntity } from "@/lib/inbox/archive-reader";
import { legacyDecisionsQuerySchema } from "@/lib/inbox/schemas";
import type { LegacyDecisionsResponse } from "@/lib/inbox/legacy-decision-types";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const org = await requireRole(inboxViewRoles());
  if (org instanceof NextResponse) return org;

  const params = new URL(request.url).searchParams;
  const query = parseOr400(
    legacyDecisionsQuerySchema,
    Object.fromEntries([...params.entries()].filter(([, value]) => value !== ""))
  );
  if (query instanceof NextResponse) return query;

  try {
    const decisions = await getLegacyDecisionsForEntity(org.orgId, {
      entityType: query.entityType,
      entityId: query.entityId,
    });
    const response: LegacyDecisionsResponse = {
      entityType: query.entityType,
      entityId: query.entityId,
      decisions,
    };
    return NextResponse.json(response);
  } catch (error) {
    captureError(error, { scope: "api.inbox.legacy-decisions.GET" });
    return NextResponse.json({ error: "Failed to load legacy decisions" }, { status: 500 });
  }
}
