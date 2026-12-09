/**
 * Web operations inbox — driver↔dispatch messages for the office.
 *
 *  - GET  /api/operations/inbox → the Active conversation list + unread total
 *  - POST /api/operations/inbox → send into a thread, or to a driver/load
 *
 * THIN BY CONSTRUCTION: gate → parse → one lib call inside `withOrg` → JSON.
 * The unread predicate, the conversation window and every send rule live in
 * `src/lib/operations-inbox/**` and `src/lib/mobile/operations-messaging.ts`,
 * because those are the parts that can be wrong in ways a route test would not
 * notice.
 *
 * WHO MAY ACT: `OPERATIONS_INBOX_VIEW_ROLES` — owner/admin/dispatcher, the SAME
 * constant `officeActorFromSession` re-checks and the same set
 * `sendOperationsMessage`'s `OFFICE_ROLES` enforces. `driver`, `accountant` and
 * `readonly` get a 403 from `requireRole` here; they would additionally be
 * refused by the send path itself. A driver's own thread lives on the native
 * route, which is unchanged.
 */
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { scheduleOperationsMessageNotification } from "@/lib/mobile/operations-notifications";
import { captureError } from "@/lib/observe";
import {
  operationsInboxSendSchema,
  operationsInboxViewRoles,
  type OperationsInboxSendResult,
} from "@/lib/operations-inbox/contract";
import { operationsSendFailureResponse } from "@/lib/operations-inbox/failure-response";
import { officeActorFromSession } from "@/lib/operations-inbox/office-actor";
import { listOperationsInboxForOffice } from "@/lib/operations-inbox/read";
import { sendOperationsInboxMessage } from "@/lib/operations-inbox/send";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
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
      listOperationsInboxForOffice(actor, tx)
    );
    return NextResponse.json(envelope);
  } catch (error) {
    captureError(error, {
      scope: "api.operations.inbox.GET",
      extra: { orgId: org.orgId },
    });
    return NextResponse.json(
      { error: "Failed to load operations messages" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(operationsInboxViewRoles());
  if (org instanceof NextResponse) return org;

  // Per-tenant sliding window, checked AFTER auth. Every accepted message fans
  // out an Expo push to a driver's phone, so a scripted burst is paid for on
  // someone else's device. Fail-open by design (see rate-limit.ts): a limiter
  // outage must not stop dispatch from talking to drivers. The NATIVE route is
  // deliberately not throttled — an outbox drain is a legitimate burst.
  const rl = await checkRateLimit("operationsMessage", org.orgId);
  if (!rl.ok) return rateLimitedResponse(rl);

  const parsed = operationsInboxSendSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid message" },
      { status: 400 }
    );
  }

  try {
    const actor = officeActorFromSession(org);
    const result = await withOrg(actor.orgId, (tx) =>
      sendOperationsInboxMessage(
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

    // A REPLAY already pushed when it was first accepted; pushing again would
    // buzz the driver's phone for a message they have had for minutes. Same
    // condition the native route uses.
    if (!result.replayed) {
      scheduleOperationsMessageNotification({
        orgId: actor.orgId,
        actorUserId: actor.userId,
        // Office-authored: this null is what makes the push read "Dispatch
        // message" and target the DRIVER's devices rather than the office's.
        actorDriverId: null,
        targetDriverId: result.targetDriverId,
        conversationId: result.conversationId,
        body: parsed.data.body,
      });
    }

    // Explicit projection, not a spread: `targetDriverId` is an internal
    // routing fact the wire contract does not carry (C-8 — a response is an
    // allowlist, never "whatever the lib happened to return").
    const body: OperationsInboxSendResult = {
      ok: true,
      conversationId: result.conversationId,
      messageId: result.messageId,
      replayed: result.replayed,
    };
    return NextResponse.json(body);
  } catch (error) {
    captureError(error, {
      scope: "api.operations.inbox.POST",
      extra: {
        orgId: org.orgId,
        conversationId: parsed.data.conversationId,
        loadId: parsed.data.loadId,
      },
    });
    return NextResponse.json(
      { error: "Failed to send operations message" },
      { status: 500 }
    );
  }
}
