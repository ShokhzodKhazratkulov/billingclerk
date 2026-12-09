import "server-only";

import { Prisma } from "@prisma/client";
import type { MobileContext } from "@/lib/mobile/context";
import {
  operationsInboxConversationStatus,
  type OperationsInboxConversation,
  type OperationsInboxConversationPreview,
  type OperationsInboxListEnvelope,
  type OperationsInboxMessage,
  type OperationsInboxThreadEnvelope,
  type OperationsInboxUnreadEnvelope,
} from "./contract";

type Db = Prisma.TransactionClient;

/**
 * How many conversations the list SHOWS. The native reader takes the same 100
 * (see `listOperationsInbox`).
 *
 * The unread TOTAL is deliberately NOT bounded by it. Counting unread only
 * inside the drawn page is how a badge reading 0 ends up beside a thread
 * showing 1: at 101 Active conversations the 101st is off the page while its
 * messages are still unread, and the two surfaces then disagree about a single
 * business fact (C-73). `unreadTotal` below spans EVERY Active conversation in
 * the org; the per-row counts are for the rows actually drawn.
 */
const CONVERSATION_WINDOW = 100;

/** How much of a thread the reader returns: the most recent N, re-ordered
 *  ascending for display. `messageCount` always reports the TRUE total from
 *  `_count`, so a truncated thread is visible as such rather than silently
 *  under-reported. */
const THREAD_MESSAGE_WINDOW = 500;

/**
 * The ONE definition of "which conversations the office inbox draws".
 *
 * Takes WINDOW + 1 so the caller can tell a full page from a truncated one
 * without a second COUNT, and drops the extra before returning.
 *
 * `{ id: "desc" }` is the final tiebreaker, not decoration: `lastMessageAt` and
 * `updatedAt` can both tie (a `createMany`, an import, two writes inside one
 * transaction), and PostgreSQL gives no stable order for tied rows under LIMIT.
 * Without a unique last key the same request can return a different page each
 * time, and a row can be both skipped and duplicated across pages.
 */
function activeConversationWindow(orgId: string) {
  return {
    where: { orgId, status: "Active" },
    orderBy: [{ lastMessageAt: "desc" }, { updatedAt: "desc" }, { id: "desc" }],
    take: CONVERSATION_WINDOW + 1,
  } satisfies Prisma.OperationsConversationFindManyArgs;
}

/** One select shape for the list (newest message only) and the thread (the
 *  window). `messages` is ordered DESC here on purpose: index 0 is the preview
 *  for both callers, and the thread reader reverses it into ascending order. */
function conversationSelect(messageTake: number) {
  return {
    id: true,
    loadId: true,
    driverId: true,
    subject: true,
    status: true,
    lastMessageAt: true,
    driver: { select: { name: true } },
    load: { select: { loadNumber: true } },
    _count: { select: { messages: true } },
    messages: {
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: messageTake,
      select: {
        id: true,
        authorUserId: true,
        authorDriverId: true,
        authorRole: true,
        authorName: true,
        body: true,
        createdAt: true,
      },
    },
  } satisfies Prisma.OperationsConversationSelect;
}

interface MessageRow {
  id: string;
  authorUserId: string;
  authorDriverId: string | null;
  authorRole: string;
  authorName: string;
  body: string;
  createdAt: Date;
}

interface ConversationRow {
  id: string;
  loadId: string | null;
  driverId: string;
  subject: string;
  status: string;
  lastMessageAt: Date | null;
  driver: { name: string };
  load: { loadNumber: string | null } | null;
  _count: { messages: number };
  /** DESC by (createdAt, id) — see `conversationSelect`. */
  messages: MessageRow[];
}

/**
 * THE CURSOR JOIN — half of the unread predicate, written once.
 *
 * LEFT, so a user who has never opened the thread still produces rows; the
 * absent cursor becomes `-infinity` in the predicate below rather than a second
 * code branch.
 */
function unreadCursorJoin(userId: string): Prisma.Sql {
  return Prisma.sql`
    LEFT JOIN "OperationsConversationRead" r
      ON  r."orgId"          = m."orgId"
      AND r."conversationId" = m."conversationId"
      AND r."userId"         = ${userId}
  `;
}

/**
 * THE UNREAD PREDICATE — the other half, and the ONE definition of "unread".
 *
 * A message is unread for this user when
 *   (a) it was created strictly after that user's cursor for the conversation
 *       — `COALESCE(lastReadAt, '-infinity')`; and
 *   (b) that user did not write it. Own messages are NEVER unread, which is
 *       what lets `send.ts` advance the sender's cursor without the sender's
 *       own message flickering as unread in between.
 *
 * BOTH shapes below — the per-conversation counts and the org-wide total —
 * embed this exact fragment and this exact join. Two hand-maintained copies of
 * one predicate is precisely how a badge and a list start disagreeing (C-73).
 */
function unreadMessagePredicate(orgId: string, userId: string): Prisma.Sql {
  return Prisma.sql`
        m."orgId"         = ${orgId}
    AND m."authorUserId" <> ${userId}
    AND m."createdAt"     > COALESCE(r."lastReadAt", '-infinity'::timestamp)
  `;
}

/**
 * Per-conversation counts for the rows the list actually draws.
 *
 * ONE statement, fully parameterized through the tagged template (no
 * interpolation of user input into SQL text), executed on the `withOrg`
 * transaction so `tenant_isolation` is in force on BOTH tables it touches.
 * The app-layer `m."orgId"` filter is defence in depth, not the isolation.
 *
 * C-20: this raw primitive is executed against a real PostgreSQL 18 database by
 * `operations-inbox.db.test.ts` — including the cross-org and own-message cases
 * — because a raw statement that has only ever run against a mock has never
 * really run at all.
 */
function unreadCountSql(
  orgId: string,
  userId: string,
  conversationIds: readonly string[]
): Prisma.Sql {
  return Prisma.sql`
    SELECT m."conversationId" AS "conversationId",
           count(*)::int      AS "unreadCount"
      FROM "OperationsMessage" m
      ${unreadCursorJoin(userId)}
     WHERE ${unreadMessagePredicate(orgId, userId)}
       AND m."conversationId" IN (${Prisma.join([...conversationIds])})
     GROUP BY m."conversationId"
  `;
}

/**
 * The ORG-WIDE total: the same predicate and the same join, windowless, scoped
 * to Active conversations by a join on the conversation itself rather than by a
 * list of ids. This is what the badge reports and what the list envelope
 * carries, so the two cannot differ even when the org holds more Active threads
 * than one page shows.
 */
function unreadTotalSql(orgId: string, userId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT count(*)::int AS "unreadTotal"
      FROM "OperationsMessage" m
      ${unreadCursorJoin(userId)}
      JOIN "OperationsConversation" c
        ON  c."orgId"  = m."orgId"
        AND c."id"     = m."conversationId"
        AND c."status" = 'Active'
     WHERE ${unreadMessagePredicate(orgId, userId)}
  `;
}

/** Every unread message in the org's Active conversations, for this user. */
export async function unreadTotalForOrg(
  tx: Db,
  orgId: string,
  userId: string
): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ unreadTotal: number | bigint }>>(
    unreadTotalSql(orgId, userId)
  );
  return Number(rows[0]?.unreadTotal ?? 0);
}

/** Unread counts for exactly the conversations the caller names. Conversations
 *  with nothing unread are ABSENT from the map (GROUP BY emits no row), so
 *  every caller reads through `?? 0`. */
export async function unreadCountsByConversation(
  tx: Db,
  orgId: string,
  userId: string,
  conversationIds: readonly string[]
): Promise<Map<string, number>> {
  // `Prisma.join([])` produces an empty IN () — invalid SQL — and there is
  // nothing to count anyway.
  if (conversationIds.length === 0) return new Map();
  const rows = await tx.$queryRaw<
    Array<{ conversationId: string; unreadCount: number | bigint }>
  >(unreadCountSql(orgId, userId, conversationIds));
  return new Map(
    rows.map((row) => [row.conversationId, Number(row.unreadCount)] as const)
  );
}

function toPreview(row: MessageRow | undefined): OperationsInboxConversationPreview | null {
  if (!row) return null;
  return {
    body: row.body,
    authorName: row.authorName,
    authorRole: row.authorRole,
    authorDriverId: row.authorDriverId,
    createdAt: row.createdAt.toISOString(),
  };
}

function toConversation(
  row: ConversationRow,
  unreadCount: number
): OperationsInboxConversation {
  return {
    id: row.id,
    loadId: row.loadId,
    loadNumber: row.load?.loadNumber ?? null,
    driverId: row.driverId,
    driverName: row.driver.name,
    subject: row.subject,
    status: operationsInboxConversationStatus(row.status),
    lastMessageAt: row.lastMessageAt?.toISOString() ?? null,
    // messages are DESC, so index 0 is the newest.
    lastMessage: toPreview(row.messages[0]),
    messageCount: row._count.messages,
    unreadCount,
  };
}

function toMessage(row: MessageRow, actorUserId: string): OperationsInboxMessage {
  return {
    id: row.id,
    authorUserId: row.authorUserId,
    authorDriverId: row.authorDriverId,
    authorRole: row.authorRole,
    authorName: row.authorName,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    // Presentation only. Authorization never reads this.
    mine: row.authorUserId === actorUserId,
  };
}

/**
 * The office list: the org's newest Active conversations, each with the
 * requesting user's own unread count, plus `hasMore` and the ORG-WIDE total.
 *
 * `unreadTotal` is deliberately NOT the sum of the drawn rows. It is the same
 * count `readOperationsUnreadTotal` returns, from the same predicate, over
 * every Active conversation in the org — so at 101 threads the surface cannot
 * show a total that silently omits the 101st (C-73). The per-row `unreadCount`
 * answers a different question ("this row"), and the two are allowed to
 * disagree in the honest direction: the total can exceed the visible sum, and
 * `hasMore` says why.
 */
export async function listOperationsInboxForOffice(
  actor: MobileContext,
  tx: Db,
  now: Date = new Date()
): Promise<OperationsInboxListEnvelope> {
  // WINDOW + 1 — the extra row is the `hasMore` probe, never returned.
  const page: ConversationRow[] = await tx.operationsConversation.findMany({
    ...activeConversationWindow(actor.orgId),
    select: conversationSelect(1),
  });
  const hasMore = page.length > CONVERSATION_WINDOW;
  const rows = hasMore ? page.slice(0, CONVERSATION_WINDOW) : page;

  const [unread, unreadTotal] = await Promise.all([
    unreadCountsByConversation(
      tx,
      actor.orgId,
      actor.userId,
      rows.map((row) => row.id)
    ),
    unreadTotalForOrg(tx, actor.orgId, actor.userId),
  ]);

  return {
    conversations: rows.map((row) => toConversation(row, unread.get(row.id) ?? 0)),
    unreadTotal,
    hasMore,
    generatedAt: now.toISOString(),
  };
}

/**
 * One thread, or `null` when the id names no conversation IN THIS ORG.
 *
 * `findFirst` carries the `orgId` filter and runs under `withOrg`, so a
 * foreign id is indistinguishable from a missing one: the caller returns the
 * ordinary 404 and reveals nothing about another tenant's rows (C-6).
 */
export async function readOperationsThread(
  actor: MobileContext,
  tx: Db,
  conversationId: string
): Promise<OperationsInboxThreadEnvelope | null> {
  const row: ConversationRow | null = await tx.operationsConversation.findFirst({
    where: { id: conversationId, orgId: actor.orgId },
    select: conversationSelect(THREAD_MESSAGE_WINDOW),
  });
  if (!row) return null;

  const unread = await unreadCountsByConversation(tx, actor.orgId, actor.userId, [
    row.id,
  ]);

  return {
    conversation: toConversation(row, unread.get(row.id) ?? 0),
    // Selected DESC (newest window), reversed → ascending by (createdAt, id).
    messages: [...row.messages]
      .reverse()
      .map((message) => toMessage(message, actor.userId)),
  };
}

/**
 * The badge. Literally the same call the list envelope makes, so the number in
 * the sidebar and the number on the surface are one query, not two that agree
 * today (C-73).
 */
export async function readOperationsUnreadTotal(
  actor: MobileContext,
  tx: Db
): Promise<OperationsInboxUnreadEnvelope> {
  return { unreadTotal: await unreadTotalForOrg(tx, actor.orgId, actor.userId) };
}
