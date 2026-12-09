/**
 * POST /api/operations/inbox/[conversationId]/read — move THIS user's read
 * cursor on this thread up to the newest message the request can see.
 *
 * Per-user, never shared: several dispatchers watch the same conversation, so
 * one of them opening it must not clear it for the others.
 *
 * 404 when the id names no conversation in the caller's org — the same answer a
 * foreign id gets, so the endpoint cannot confirm another tenant's ids (C-6).
 * The request body is not read at all, and no client-supplied timestamp exists
 * to trust: the cursor value comes from the messages themselves (mark-read.ts).
 */
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { operationsInboxViewRoles } from "@/lib/operations-inbox/contract";
import { markOperationsConversationRead } from "@/lib/operations-inbox/mark-read";
import { officeActorFromSession } from "@/lib/operations-inbox/office-actor";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ conversationId: string }> };

export async function POST(_request: NextRequest, { params }: Ctx) {
  const org = await requireRole(operationsInboxViewRoles());
  if (org instanceof NextResponse) return org;

  try {
    const { conversationId } = await params;
    const actor = officeActorFromSession(org);
    const marked = await withOrg(actor.orgId, (tx) =>
      markOperationsConversationRead(actor, tx, conversationId)
    );
    if (!marked) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    captureError(error, {
      scope: "api.operations.inbox.read.POST",
      extra: { orgId: org.orgId },
    });
    return NextResponse.json(
      { error: "Failed to mark the conversation read" },
      { status: 500 }
    );
  }
}
