import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireMobileContext } from "@/lib/mobile/context";
import { operationsMessageInputSchema } from "@/lib/mobile/operations-contract";
import {
  listOperationsInbox,
  sendOperationsMessage,
} from "@/lib/mobile/operations-messaging";
import { scheduleOperationsMessageNotification } from "@/lib/mobile/operations-notifications";
import { captureError } from "@/lib/observe";
// The refusal→HTTP table this file used to hold inline. Moved verbatim so the
// web transport maps the same reasons to the same codes rather than keeping a
// second copy; every status and message for a reason THIS route can produce is
// unchanged.
import { operationsSendFailureResponse } from "@/lib/operations-inbox/failure-response";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;

  try {
    const conversations = await withOrg(actor.orgId, (tx) =>
      listOperationsInbox(actor, tx)
    );
    if (conversations === null) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    return NextResponse.json({ conversations });
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.operations.inbox.GET",
      extra: { orgId: actor.orgId },
    });
    return NextResponse.json(
      { error: "Failed to load operations messages" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  const parsed = operationsMessageInputSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid message" },
      { status: 400 }
    );
  }

  try {
    const result = await withOrg(actor.orgId, (tx) =>
      sendOperationsMessage(
        actor,
        parsed.data,
        {
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      )
    );
    if (!result.ok) return operationsSendFailureResponse(result);
    if (!result.replayed) {
      scheduleOperationsMessageNotification({
        orgId: actor.orgId,
        actorUserId: actor.userId,
        actorDriverId: actor.driverId,
        targetDriverId: result.targetDriverId,
        conversationId: result.conversationId,
        body: parsed.data.body,
      });
    }
    return NextResponse.json(result);
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.operations.inbox.POST",
      extra: { orgId: actor.orgId, loadId: parsed.data.loadId },
    });
    return NextResponse.json(
      { error: "Failed to send operations message" },
      { status: 500 }
    );
  }
}
