/**
 * POST /api/inbox/items/:id/actions — the ONE way an inbox action runs.
 *
 * THIN, in the house order: `requireRole` → header/body parse → lib. Every rule
 * that decides anything lives under `src/lib/inbox/`; this file translates HTTP
 * into `executeInboxAction` and its semantic result back into a status code.
 *
 * ROLE (DEFECT_LOG C-2). The route gate is `INBOX_ACTION_ROLES` — the union of
 * every registered action's `requiredRoles`, DERIVED from the catalog at module
 * load, not a literal that claims to be a derivation. It is deliberately NOT the
 * authorization decision: the executor re-reads the caller's membership row
 * under `FOR UPDATE` inside the effect transaction and re-checks THAT role
 * against the SPECIFIC action's `requiredRoles`, so a role revoked between this
 * check and the effect still denies, and a narrower future action is enforced
 * without touching this file. The client's `allowedActions` (R7) will be
 * computed server-side from the same catalog — a drawn button is never the gate.
 *
 * THE `Idempotency-Key` HEADER IS MANDATORY and never synthesized server-side.
 * Without it a retried click is a second effect; synthesizing one would make
 * every retry a NEW command, which is the same bug wearing a helpful face. It is
 * stored verbatim as `InboxCommand.requestId` under `@@unique([orgId,
 * requestId])`, so it is bounded HERE, at the edge, rather than letting an
 * unbounded header reach a unique index.
 *
 * EVERY STATUS CARRIES A RECEIPT. 409/422/403 bodies are receipts too, not
 * `{error}` envelopes — a client must be able to tell "the card moved under you"
 * from "your role changed" from "the effect ran but could not be confirmed"
 * without parsing prose.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/require-role";
import { captureError } from "@/lib/observe";
import { parseOr400 } from "@/lib/validation";
import { executeInboxAction, InboxActionInputError } from "@/lib/inbox/executor";
import { httpStatusForInboxAction } from "@/lib/inbox/action-result";
import { INBOX_ACTION_ROLES } from "@/lib/inbox/actions/catalog";
import { paymentCutoverResponse } from "@/lib/payments/payment-route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Bounded because it is stored verbatim in a unique index. */
const MAX_IDEMPOTENCY_KEY_LENGTH = 200;

const bodySchema = z
  .object({
    actionId: z.string().min(1).max(100),
    /** Both lifted from the item DTO the operator is LOOKING AT. A mismatch is
     *  a 409, not an error to paper over — it is the CAS protection. */
    expectedVersion: z.number().int().min(1),
    expectedFingerprint: z.string().min(1).max(200),
    /** Validated by the ACTION's own schema inside the executor, because the
     *  shape depends on which action this is. */
    args: z.unknown().optional(),
  })
  .strict();

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole([...INBOX_ACTION_ROLES]);
  if (org instanceof NextResponse) return org;

  const itemId = (await params).id;
  if (typeof itemId !== "string" || itemId.length === 0 || itemId.length > 100) {
    return NextResponse.json({ error: "Invalid item id" }, { status: 400 });
  }

  const idempotencyKey = request.headers.get("idempotency-key")?.trim() ?? "";
  if (idempotencyKey.length === 0 || idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    return NextResponse.json(
      { error: "Idempotency-Key header is required", maxLength: MAX_IDEMPOTENCY_KEY_LENGTH },
      { status: 400 }
    );
  }

  const body = parseOr400(bodySchema, await request.json().catch(() => ({})));
  if (body instanceof NextResponse) return body;

  try {
    const result = await executeInboxAction({
      orgId: org.orgId,
      // Structural attribution: the actor is built from the resolved server
      // session, never from anything in the request body.
      actor: {
        orgId: org.orgId,
        userId: org.userId,
        email: org.email,
        role: org.role,
        channel: "web",
        clientId: null,
        grantId: null,
      },
      itemId,
      actionId: body.actionId,
      requestId: idempotencyKey,
      args: body.args ?? {},
      expectedVersion: body.expectedVersion,
      expectedFingerprint: body.expectedFingerprint,
      // ONE clock per action: the claim, the effect, the observation and every
      // timestamp they write come from this instant.
      now: new Date(),
    });
    return NextResponse.json(result, { status: httpStatusForInboxAction(result) });
  } catch (error) {
    const cutover = paymentCutoverResponse(error);
    if (cutover) return cutover;
    if (error instanceof InboxActionInputError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 400 });
    }
    // Includes `CriticalAuditError`: a fail-closed audit refusal rolled ITS
    // transaction back, and a 500 is the honest answer — never a 2xx.
    //
    // WHAT A 500 DOES AND DOES NOT PROMISE, stated precisely because the obvious
    // reading is wrong on one lane. On the LOCAL lane it does mean nothing was
    // committed: the effect, the receipt and the audit share one transaction, so
    // an audit refusal takes the effect with it. On the REMOTE lane it does NOT:
    // the send is outside every transaction, so a throw from a settle or
    // `Unknown`-audit write can arrive AFTER an irreversible call. The durable
    // truth is the `InboxCommand` row the reconciler will terminalize, not this
    // status code.
    captureError(error, { scope: "api.inbox.action", extra: { orgId: org.orgId, itemId } });
    return NextResponse.json({ error: "Failed to run the action" }, { status: 500 });
  }
}
