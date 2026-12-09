import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { MobileContext } from "@/lib/mobile/context";

type Db = Prisma.TransactionClient;

/**
 * ADVANCE this user's read cursor on this conversation to the NEWEST MESSAGE
 * THIS TRANSACTION CAN SEE — never to the wall clock.
 *
 * WHY NOT `now()`: the two clocks are not the same clock. A driver's message is
 * stamped `createdAt` when its transaction starts and becomes VISIBLE when that
 * transaction commits, tens to hundreds of milliseconds later. A cursor set to
 * the office user's wall clock therefore covers messages the office user could
 * not possibly have seen — marked read forever, on a screen that never rendered
 * them. The mirror-image bug is a message stamped slightly in the FUTURE (a
 * skewed writer, a backdated import): the wall clock never reaches it, so the
 * thread can never be cleared at all.
 *
 * `max(m."createdAt")` over the rows THIS SNAPSHOT sees is the honest answer to
 * "what had arrived when the operator looked": an in-flight message is simply
 * not in the aggregate, so the next read still shows it.
 *
 * ONE STATEMENT. The previous shape was an advisory lock, a `findUnique` and an
 * upsert — three round trips implementing a compare-and-set the database does
 * atomically. `ON CONFLICT … GREATEST(...)` makes the cursor monotonic BY
 * CONSTRUCTION rather than by a read the code must remember to perform, so there
 * is no interleaving left to serialize and NO advisory lock in the read path at
 * all. (The send path still takes its own `requestId` lock inside
 * `sendOperationsMessage`; with this one gone, no path in this slice takes two
 * locks, so the C-57 ordering question it used to raise no longer exists.)
 *
 * `HAVING max(...) IS NOT NULL` makes an empty thread a genuine no-op: the
 * aggregate would otherwise return one all-NULL row, and inserting it would
 * violate `lastReadAt NOT NULL`.
 *
 * RLS: run under `withOrg`, so `tenant_isolation` governs the SELECT and the
 * policy's WITH CHECK governs the INSERT. The `m."orgId" = <org>` filter is
 * defence in depth, not the isolation.
 *
 * C-20: executed against a real PostgreSQL 18 database by
 * `operations-inbox-write.db.test.ts` — including the in-flight, empty-thread
 * and never-backwards cases — because a raw statement that has only ever met a
 * mock has never really run.
 */
export async function advanceOperationsReadCursor(
  actor: MobileContext,
  tx: Db,
  conversationId: string
): Promise<void> {
  // The repo mints ids for raw inserts with randomUUID() (loadboard-roster.ts,
  // compliance/write.ts, loads/create.ts): the model's @default(cuid()) never
  // fires for a statement Prisma did not build.
  const id = randomUUID();
  await tx.$executeRaw`
    INSERT INTO "OperationsConversationRead"
      ("id", "orgId", "conversationId", "userId", "lastReadAt", "createdAt", "updatedAt")
    SELECT ${id}, ${actor.orgId}, ${conversationId}, ${actor.userId},
           max(m."createdAt"), now(), now()
      FROM "OperationsMessage" m
     WHERE m."orgId"          = ${actor.orgId}
       AND m."conversationId" = ${conversationId}
    HAVING max(m."createdAt") IS NOT NULL
    ON CONFLICT ("orgId", "conversationId", "userId")
    DO UPDATE SET
      "lastReadAt" = GREATEST(EXCLUDED."lastReadAt", "OperationsConversationRead"."lastReadAt"),
      "updatedAt"  = now()
  `;
}

/**
 * Mark one conversation read for the requesting office user.
 *
 * Returns `false` — never throws, never creates — when the id names no
 * conversation in this org. The scope check is a real query under `withOrg`,
 * not a trust of the URL: without it the composite FK would be the only thing
 * standing between a guessed foreign id and a row, and a 500 from a constraint
 * is not an authorization answer (C-6).
 *
 * `true` with NO row written is the correct answer for a thread holding no
 * messages: there is nothing to have read, and a cursor with no message to
 * point at would be a fact about nothing.
 *
 * No `logAction`: this is a read receipt, not a mutation of business truth.
 */
export async function markOperationsConversationRead(
  actor: MobileContext,
  tx: Db,
  conversationId: string
): Promise<boolean> {
  const conversation = await tx.operationsConversation.findFirst({
    where: { id: conversationId, orgId: actor.orgId },
    select: { id: true },
  });
  if (!conversation) return false;

  await advanceOperationsReadCursor(actor, tx, conversation.id);
  return true;
}
