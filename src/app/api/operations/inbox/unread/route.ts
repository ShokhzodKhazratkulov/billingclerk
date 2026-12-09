/**
 * GET /api/operations/inbox/unread — the sidebar badge.
 *
 * A STATIC segment, so Next resolves it before the sibling
 * `[conversationId]` route; a conversation id is a cuid and can never be the
 * literal "unread", so nothing is shadowed.
 *
 * The number comes from `readOperationsUnreadTotal`, which walks the SAME
 * conversation window and the SAME unread predicate the list uses — the badge
 * and the list are arithmetically incapable of disagreeing (C-73).
 */
import { NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { operationsInboxViewRoles } from "@/lib/operations-inbox/contract";
import { officeActorFromSession } from "@/lib/operations-inbox/office-actor";
import { readOperationsUnreadTotal } from "@/lib/operations-inbox/read";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const org = await requireRole(operationsInboxViewRoles());
  if (org instanceof NextResponse) return org;

  try {
    const actor = officeActorFromSession(org);
    const envelope = await withOrg(actor.orgId, (tx) =>
      readOperationsUnreadTotal(actor, tx)
    );
    return NextResponse.json(envelope);
  } catch (error) {
    captureError(error, {
      scope: "api.operations.inbox.unread.GET",
      extra: { orgId: org.orgId },
    });
    return NextResponse.json(
      { error: "Failed to load unread messages" },
      { status: 500 }
    );
  }
}
