import "server-only";

import type { Prisma } from "@prisma/client";
import type { MobileContext } from "@/lib/mobile/context";
import {
  sendOperationsMessage,
  sendOperationsMessageToConversation,
  type SendOperationsMessageResult,
} from "@/lib/mobile/operations-messaging";
import type { OperationsInboxSendInput } from "./contract";
import { advanceOperationsReadCursor } from "./mark-read";

type Db = Prisma.TransactionClient;

/** The audit `route` the web transport stamps. The native transport keeps its
 *  own literal as `sendOperationsMessage`'s default. */
export const OPERATIONS_INBOX_SEND_ROUTE = "POST /api/operations/inbox";

/** Every way an office send can be refused: the existing send's vocabulary plus
 *  the one refusal only the web addressing mode can produce. */
export type OperationsInboxSendFailureReason =
  | Exclude<SendOperationsMessageResult, { ok: true }>["reason"]
  | "conversation_not_found";

export type SendOperationsInboxMessageResult =
  | Extract<SendOperationsMessageResult, { ok: true }>
  | { ok: false; reason: OperationsInboxSendFailureReason };

/**
 * NAMESPACE a client-supplied `requestId` to the actor who sent it.
 *
 * `clientMutationId` is unique per ORG, and the replay check keys on it alone.
 * A web client that picked a `requestId` some other actor in the org had
 * already used — a native outbox id, a colleague's, or the same person on a
 * second device — was answered `200 {ok:true, replayed:true}` carrying THEIR
 * messageId: nothing was written, no push was sent, and the sender's screen
 * showed a delivered message that does not exist. That is fabricated success
 * (C-7), and the fix is to make the idempotency key mean "this actor's request"
 * rather than "some request in this org".
 *
 * The native transport is untouched: its ids are minted by one device's outbox
 * and already unique per driver, and re-keying them would orphan every id an
 * installed app already holds.
 *
 * The composed value can exceed the 120-character bound the CLIENT half is
 * validated against, and that is fine — the core never re-validates it; the
 * column is TEXT. `:` is inside the native charset, so the composed key stays
 * within the same alphabet (pinned by a test).
 */
function namespacedRequestId(actor: MobileContext, requestId: string): string {
  return `web:${actor.userId}:${requestId}`;
}

/**
 * Office send. A thin adapter over the operations-messaging server.
 *
 * It does three things the native transport does not:
 *
 *  1. ADDRESSES A THREAD. The web replies into an open conversation; the native
 *     outbox only ever addresses a driver or a load. A reply goes through
 *     `sendOperationsMessageToConversation`, which appends to THAT conversation
 *     and takes its target from the row. It deliberately does NOT re-derive the
 *     target from the thread's load: a load since unassigned would answer
 *     `target_required` ("Select an assigned driver or load") and one since
 *     reassigned `assignment_conflict` — refusals the replying operator cannot
 *     act on, since the schema forbids naming a target alongside a conversation.
 *     An id that names no conversation in this org is `conversation_not_found`,
 *     the same information-free refusal a foreign id gets (C-6).
 *
 *  2. NAMESPACES THE IDEMPOTENCY KEY to the sending user (see above).
 *
 *  3. ADVANCES THE SENDER'S OWN READ CURSOR. Sending IS reading: without this
 *     the office user's reply would leave the thread looking unattended in
 *     their own list. It runs inside the caller's transaction, so a failed send
 *     never leaves a cursor claiming the thread was read.
 *
 * The cursor is advanced on a REPLAY too. A replay means the message is already
 * durable (this exact key was accepted before) — the user is looking at a thread
 * they have now certainly seen, and refusing to move the cursor would leave a
 * retried send permanently unread.
 */
export async function sendOperationsInboxMessage(
  actor: MobileContext,
  input: OperationsInboxSendInput,
  metadata: { ip?: string; userAgent?: string },
  tx: Db,
  now: Date = new Date()
): Promise<SendOperationsInboxMessageResult> {
  const core = {
    requestId: namespacedRequestId(actor, input.requestId),
    body: input.body,
  };
  const audit = { ...metadata, route: OPERATIONS_INBOX_SEND_ROUTE };

  let result: SendOperationsMessageResult;
  if (input.conversationId) {
    const conversation = await tx.operationsConversation.findFirst({
      where: { id: input.conversationId, orgId: actor.orgId },
      select: { id: true, scopeKey: true, driverId: true },
    });
    if (!conversation) return { ok: false, reason: "conversation_not_found" };
    result = await sendOperationsMessageToConversation(
      actor,
      conversation,
      core,
      audit,
      tx,
      now
    );
  } else {
    result = await sendOperationsMessage(
      actor,
      {
        ...core,
        ...(input.driverId === undefined ? {} : { driverId: input.driverId }),
        ...(input.loadId === undefined ? {} : { loadId: input.loadId }),
      },
      audit,
      tx,
      now
    );
  }
  if (!result.ok) return result;

  await advanceOperationsReadCursor(actor, tx, result.conversationId);
  return result;
}
