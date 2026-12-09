/**
 * GET /api/operations/inbox/[conversationId] — one thread.
 *
 * A conversation that is not in the caller's org is `null` from the reader and
 * an ordinary 404 here: identical to "no such conversation", so the response
 * cannot be used to probe another tenant's ids (C-6).
 */
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { operationsInboxViewRoles } from "@/lib/operations-inbox/contract";
import { officeActorFromSession } from "@/lib/operations-inbox/office-actor";
import { readOperationsThread } from "@/lib/operations-inbox/read";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ conversationId: string }> };

export async function GET(_request: NextRequest, { params }: Ctx) {
  const org = await requireRole(operationsInboxViewRoles());
  if (org instanceof NextResponse) return org;

  try {
    const { conversationId } = await params;
    const actor = officeActorFromSession(org);
    const envelope = await withOrg(actor.orgId, (tx) =>
      readOperationsThread(actor, tx, conversationId)
    );
    if (!envelope) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }
    return NextResponse.json(envelope);
  } catch (error) {
    captureError(error, {
      scope: "api.operations.inbox.thread.GET",
      extra: { orgId: org.orgId },
    });
    return NextResponse.json(
      { error: "Failed to load the conversation" },
      { status: 500 }
    );
  }
}
