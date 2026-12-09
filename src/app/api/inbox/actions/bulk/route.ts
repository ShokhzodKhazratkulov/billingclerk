/**
 * POST /api/inbox/actions/bulk — the batched decision (owner ruling D5).
 *
 * THIN, in the house order: `requireRole` → header/body parse → lib. Every rule
 * that decides anything — the server-side exposure recompute, the typed-total
 * equality, the `AppConfig` cap, the per-member CAS and precondition re-derive —
 * lives in `src/lib/inbox/bulk.ts`.
 *
 * THE `Idempotency-Key` HEADER IS THE BATCH ID, and it is mandatory. Each member
 * derives `${batchId}:${itemId}` as its own `InboxCommand.requestId`, so:
 *  · a retried batch (a timeout, a double-click, a refresh) replays every
 *    member's stored receipt instead of booking a second time;
 *  · a genuinely new batch over the same cards is a different key and therefore
 *    a different decision.
 * Synthesizing one server-side would make every retry a fresh batch, which is
 * the same double-booking bug wearing a helpful face.
 *
 * THE STATUS CODES. 200 when the batch RAN — even with skipped or failed
 * members, because partial success is a first-class outcome and the body reports
 * it per item. A refusal that ran nothing is 409 (the confirmation or the cap)
 * or 422 (the action itself may not be batched). Never a 200 for a batch that
 * did not happen.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/require-role";
import { captureError } from "@/lib/observe";
import { parseOr400 } from "@/lib/validation";
import { INBOX_ACTION_ROLES } from "@/lib/inbox/actions/catalog";
import {
  INBOX_BULK_MAX_ITEMS,
  executeInboxBulk,
  type InboxBulkRefusalCode,
} from "@/lib/inbox/bulk";
import { InboxActionInputError } from "@/lib/inbox/executor";
import { paymentCutoverResponse } from "@/lib/payments/payment-route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Bounded because it is the prefix of a value stored in a unique index. */
const MAX_BATCH_KEY_LENGTH = 120;

const bodySchema = z
  .object({
    actionId: z.string().min(1).max(100),
    /** Bounded HERE as well as in the lib: an unbounded array reaches a
     *  `findMany({ id: { in: … } })` before the lib's ceiling is consulted. */
    itemIds: z.array(z.string().min(1).max(100)).min(1).max(INBOX_BULK_MAX_ITEMS),
    /**
     * THE NUMBER THE OPERATOR TYPED, in integer cents. It is not trusted for a
     * moment: the server re-reads every card's exposure and refuses unless its
     * own sum matches this EXACTLY (C-2). It exists so the human confirms a
     * figure, not a count.
     */
    typedConfirmationCents: z.number().int().min(0),
    args: z.unknown().optional(),
  })
  .strict();

/** A refusal that ran nothing → the status that says "fix something and retry",
 *  never one that implies the batch happened. */
function statusForRefusal(code: InboxBulkRefusalCode): number {
  switch (code) {
    case "action_unknown":
      return 400;
    case "action_not_bulk_eligible":
      return 422;
    case "item_not_found":
      return 404;
    default:
      // confirmation_mismatch · cap_exceeded · item_unpriced · mixed_exposure_basis ·
      // duplicate_items · too_many_items — all "your selection or your number is wrong, look
      // again", which is a conflict with the server's view of the world.
      return 409;
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole([...INBOX_ACTION_ROLES]);
  if (org instanceof NextResponse) return org;

  const batchId = request.headers.get("idempotency-key")?.trim() ?? "";
  if (batchId.length === 0 || batchId.length > MAX_BATCH_KEY_LENGTH) {
    return NextResponse.json(
      { error: "Idempotency-Key header is required", maxLength: MAX_BATCH_KEY_LENGTH },
      { status: 400 }
    );
  }

  const body = parseOr400(bodySchema, await request.json().catch(() => ({})));
  if (body instanceof NextResponse) return body;

  try {
    const result = await executeInboxBulk({
      orgId: org.orgId,
      session: org,
      // Structural attribution: built from the resolved server session, never
      // from anything in the request body.
      actor: {
        orgId: org.orgId,
        userId: org.userId,
        email: org.email,
        role: org.role,
        channel: "web",
        clientId: null,
        grantId: null,
      },
      actionId: body.actionId,
      itemIds: body.itemIds,
      typedConfirmationCents: body.typedConfirmationCents,
      batchId,
      args: body.args ?? {},
      // ONE clock for the whole batch.
      now: new Date(),
    });
    return NextResponse.json(result, {
      status: result.ok ? 200 : statusForRefusal(result.code),
    });
  } catch (error) {
    const cutover = paymentCutoverResponse(error);
    if (cutover) return cutover;
    if (error instanceof InboxActionInputError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 400 });
    }
    captureError(error, { scope: "api.inbox.bulk", extra: { orgId: org.orgId, batchId } });
    return NextResponse.json({ error: "Failed to run the batch" }, { status: 500 });
  }
}
