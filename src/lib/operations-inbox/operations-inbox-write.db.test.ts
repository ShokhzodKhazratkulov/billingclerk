import { afterAll, beforeAll, describe, expect, it } from "vitest";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { markOperationsConversationRead } from "./mark-read";
import {
  cleanupOperationsInbox,
  createOperationsInboxFixture,
  seedOperationsInbox,
  CURSOR_LATE,
  CURSOR_MIDDLE,
  INFLIGHT_LATE_ARRIVAL,
  INFLIGHT_SEEDED,
  T1,
  T3,
} from "./operations-inbox.db-fixtures";
import { unreadCountsByConversation } from "./read";
import { sendOperationsInboxMessage } from "./send";

/**
 * The web operations inbox WRITE path against a REAL PostgreSQL 18 database
 * (production's major, C-66): the read cursor — creation, upsert, per-user
 * independence, monotonicity, the strict `>` boundary, concurrency — and the
 * office send. The read path is `operations-inbox.db.test.ts`; the two share
 * one seed (`operations-inbox.db-fixtures.ts`) and were one file until it
 * passed the 600-line ceiling.
 *
 * Every case here rides on statements that really execute: the advisory lock
 * (`$executeRaw`), the cursor upsert, and the unread `$queryRaw` that reads the
 * cursor back. A mocked client would happily "return" whatever a test asked for
 * (C-20), and the monotonic guard in particular is a comparison against a value
 * only the database holds.
 *
 * ISOLATION, PRECISELY: this connects as the migration owner (BYPASSRLS), so
 * the cross-tenant refusals here prove the APP-LAYER scope, not the policy.
 * The `tenant_isolation` policy is proven as `rls_app` in
 * `operations-inbox-rls.db.test.ts`.
 *
 * GATING: skips cleanly when DATABASE_URL is unset.
 */
const DB_URL = process.env.DATABASE_URL;
const fx = createOperationsInboxFixture();
const { orgA, officeUser, otherOfficeUser, driverA, driverB, office } = fx;

describe.skipIf(!DB_URL)("web operations inbox — writes on real PostgreSQL", () => {
  beforeAll(async () => {
    await seedOperationsInbox(fx);
  });

  afterAll(async () => {
    if (!DB_URL) return;
    await cleanupOperationsInbox(fx);
  });

  describe("markOperationsConversationRead", () => {
    it("creates the cursor AT THE NEWEST MESSAGE, and is idempotent", async () => {
      const marked = await withOrg(orgA, (tx) =>
        markOperationsConversationRead(office, tx, fx.convDirect)
      );
      expect(marked).toBe(true);

      const after = await withOrg(orgA, (tx) =>
        unreadCountsByConversation(tx, orgA, officeUser, [fx.convDirect])
      );
      expect(after.get(fx.convDirect)).toBeUndefined();

      // T1 is convDirect's only (and therefore newest) message. NOT a wall
      // clock: the cursor is a statement about the conversation, not the hour.
      const rows = await prisma.operationsConversationRead.findMany({
        where: { orgId: orgA, conversationId: fx.convDirect, userId: officeUser },
        select: { lastReadAt: true },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0].lastReadAt.toISOString()).toBe(T1.toISOString());

      // A second mark with nothing new to see changes nothing and adds no row.
      await withOrg(orgA, (tx) =>
        markOperationsConversationRead(office, tx, fx.convDirect)
      );
      const again = await prisma.operationsConversationRead.findMany({
        where: { orgId: orgA, conversationId: fx.convDirect, userId: officeUser },
        select: { lastReadAt: true },
      });
      expect(again).toHaveLength(1);
      expect(again[0].lastReadAt.toISOString()).toBe(T1.toISOString());
    });

    it("an IN-FLIGHT message is not swallowed by the operator's clock", async () => {
      // The reproduction: a message minted BEFORE the click that commits after
      // it. A cursor set to `now` (~10:05) would cover 10:04:59 forever, and
      // the office would never see it.
      await fx.seedMessage({
        orgId: orgA,
        conversationId: fx.convInflight,
        authorUserId: otherOfficeUser,
        authorRole: "dispatcher",
        body: "Visible when the operator clicked.",
        createdAt: INFLIGHT_SEEDED,
      });

      await withOrg(orgA, (tx) =>
        markOperationsConversationRead(office, tx, fx.convInflight)
      );
      const cursor = await prisma.operationsConversationRead.findFirstOrThrow({
        where: { orgId: orgA, conversationId: fx.convInflight, userId: officeUser },
        select: { lastReadAt: true },
      });
      // EXACTLY the message it could see — not the wall clock, which is later.
      expect(cursor.lastReadAt.toISOString()).toBe(INFLIGHT_SEEDED.toISOString());

      // Now the in-flight message lands, stamped before the click.
      await fx.seedMessage({
        orgId: orgA,
        conversationId: fx.convInflight,
        authorUserId: otherOfficeUser,
        authorRole: "dispatcher",
        body: "Committed after the click, stamped before it.",
        createdAt: INFLIGHT_LATE_ARRIVAL,
      });
      const counts = await withOrg(orgA, (tx) =>
        unreadCountsByConversation(tx, orgA, officeUser, [fx.convInflight])
      );
      expect(counts.get(fx.convInflight)).toBe(1);
    });

    it("a zero-message thread is a no-op — no cursor row at all", async () => {
      const marked = await withOrg(orgA, (tx) =>
        markOperationsConversationRead(office, tx, fx.convEmpty)
      );
      // The thread exists and there is nothing to have read: success, no row.
      expect(marked).toBe(true);
      const rows = await prisma.operationsConversationRead.count({
        where: { orgId: orgA, conversationId: fx.convEmpty },
      });
      expect(rows).toBe(0);
    });

    it("a message that arrives AFTER the cursor becomes unread again", async () => {
      const cursor = await prisma.operationsConversationRead.findFirstOrThrow({
        where: { orgId: orgA, conversationId: fx.convDirect, userId: officeUser },
        select: { lastReadAt: true },
      });
      await fx.seedMessage({
        orgId: orgA,
        conversationId: fx.convDirect,
        authorUserId: otherOfficeUser,
        authorRole: "dispatcher",
        body: "One more thing.",
        createdAt: new Date(cursor.lastReadAt.getTime() + 1_000),
      });

      const counts = await withOrg(orgA, (tx) =>
        unreadCountsByConversation(tx, orgA, officeUser, [fx.convDirect])
      );
      expect(counts.get(fx.convDirect)).toBe(1);
    });

    it("is per USER — one dispatcher reading does not clear it for another", async () => {
      // Several dispatchers watch one thread. Reading is a fact about a PERSON.
      await withOrg(orgA, (tx) =>
        markOperationsConversationRead(office, tx, fx.convLoad)
      );
      const [mine, theirs] = await withOrg(orgA, async (tx) => [
        await unreadCountsByConversation(tx, orgA, officeUser, [fx.convLoad]),
        await unreadCountsByConversation(tx, orgA, otherOfficeUser, [fx.convLoad]),
      ]);
      expect(mine.get(fx.convLoad)).toBeUndefined();
      // Both of convLoad's messages are unread for the OTHER dispatcher — he
      // wrote neither, and his own cursor was never moved.
      expect(theirs.get(fx.convLoad)).toBe(2);
    });

    it("refuses (false, no row) for another tenant's conversation", async () => {
      const marked = await withOrg(orgA, (tx) =>
        markOperationsConversationRead(office, tx, fx.convForeign)
      );
      expect(marked).toBe(false);
      const leaked = await prisma.operationsConversationRead.count({
        where: { conversationId: fx.convForeign },
      });
      expect(leaked).toBe(0);
    });

    it("a cursor never moves BACKWARDS — GREATEST holds it", async () => {
      // A cursor can legitimately sit AHEAD of the newest message: a concurrent
      // reader saw a message this snapshot cannot, or a row was later removed.
      // Recomputing max(createdAt) must never drag it back and resurrect
      // messages the operator has already read, so the write is a GREATEST.
      await withOrg(orgA, (tx) =>
        markOperationsConversationRead(office, tx, fx.convCursor)
      );
      // Newest message in convCursor is CURSOR_MIDDLE.
      const seeded = await prisma.operationsConversationRead.findFirstOrThrow({
        where: { orgId: orgA, conversationId: fx.convCursor, userId: officeUser },
        select: { lastReadAt: true },
      });
      expect(seeded.lastReadAt.toISOString()).toBe(CURSOR_MIDDLE.toISOString());

      // Plant a cursor AHEAD of every message in the thread.
      await prisma.operationsConversationRead.updateMany({
        where: { orgId: orgA, conversationId: fx.convCursor, userId: officeUser },
        data: { lastReadAt: CURSOR_LATE },
      });

      const marked = await withOrg(orgA, (tx) =>
        markOperationsConversationRead(office, tx, fx.convCursor)
      );
      expect(marked).toBe(true);

      const rows = await prisma.operationsConversationRead.findMany({
        where: { orgId: orgA, conversationId: fx.convCursor, userId: officeUser },
        select: { lastReadAt: true },
      });
      expect(rows).toHaveLength(1);
      // Without GREATEST this would fall back to CURSOR_MIDDLE.
      expect(rows[0].lastReadAt.toISOString()).toBe(CURSOR_LATE.toISOString());
    });

    it("the newest message itself is READ — the predicate is strictly greater", async () => {
      // The cursor lands exactly ON max(createdAt), so `createdAt > lastReadAt`
      // is what makes that message read rather than eternally unread.
      const newest = new Date(CURSOR_LATE.getTime() + 60_000);
      await fx.seedMessage({
        orgId: orgA,
        conversationId: fx.convCursor,
        authorUserId: otherOfficeUser,
        authorRole: "dispatcher",
        body: "The newest message at the moment of the read.",
        createdAt: newest,
      });
      await withOrg(orgA, (tx) =>
        markOperationsConversationRead(office, tx, fx.convCursor)
      );
      const cursor = await prisma.operationsConversationRead.findFirstOrThrow({
        where: { orgId: orgA, conversationId: fx.convCursor, userId: officeUser },
        select: { lastReadAt: true },
      });
      expect(cursor.lastReadAt.toISOString()).toBe(newest.toISOString());

      const same = await withOrg(orgA, (tx) =>
        unreadCountsByConversation(tx, orgA, officeUser, [fx.convCursor])
      );
      expect(same.get(fx.convCursor)).toBeUndefined();

      // One millisecond later is the first thing that IS unread.
      await fx.seedMessage({
        orgId: orgA,
        conversationId: fx.convCursor,
        authorUserId: otherOfficeUser,
        authorRole: "dispatcher",
        body: "One millisecond after the read.",
        createdAt: new Date(newest.getTime() + 1),
      });
      const next = await withOrg(orgA, (tx) =>
        unreadCountsByConversation(tx, orgA, officeUser, [fx.convCursor])
      );
      expect(next.get(fx.convCursor)).toBe(1);
    });

    it("concurrent marks on one thread do not collide on the unique index", async () => {
      const results = await Promise.all([
        withOrg(orgA, (tx) =>
          markOperationsConversationRead(office, tx, fx.convLoad)
        ),
        withOrg(orgA, (tx) =>
          markOperationsConversationRead(office, tx, fx.convLoad)
        ),
      ]);
      expect(results).toEqual([true, true]);
      const rows = await prisma.operationsConversationRead.count({
        where: { orgId: orgA, conversationId: fx.convLoad, userId: officeUser },
      });
      expect(rows).toBe(1);
    });
  });

  describe("sendOperationsInboxMessage", () => {
    it("derives driver + load FROM the conversation and marks the sender read", async () => {
      const requestId = `${fx.run}-send-1`;
      const at = new Date(T3.getTime() + 300_000);
      const result = await withOrg(orgA, (tx) =>
        sendOperationsInboxMessage(
          office,
          { requestId, body: "Copy that.", conversationId: fx.convLoad },
          { ip: "203.0.113.7", userAgent: "HaulspanCommand/test" },
          tx,
          at
        )
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.conversationId).toBe(fx.convLoad);
      expect(result.targetDriverId).toBe(driverA);
      expect(result.replayed).toBe(false);

      const message = await prisma.operationsMessage.findUniqueOrThrow({
        where: { id: result.messageId },
        select: { authorDriverId: true, authorRole: true, body: true, orgId: true },
      });
      // Office-authored: no driver identity is fabricated for the dispatcher.
      expect(message.authorDriverId).toBeNull();
      expect(message.authorRole).toBe("dispatcher");
      expect(message.orgId).toBe(orgA);

      const cursor = await prisma.operationsConversationRead.findFirstOrThrow({
        where: { orgId: orgA, conversationId: fx.convLoad, userId: officeUser },
        select: { lastReadAt: true },
      });
      expect(cursor.lastReadAt.toISOString()).toBe(at.toISOString());

      const counts = await withOrg(orgA, (tx) =>
        unreadCountsByConversation(tx, orgA, officeUser, [fx.convLoad])
      );
      expect(counts.get(fx.convLoad)).toBeUndefined();
    });

    it("stamps the WEB route on the audit row", async () => {
      const audit = await prisma.auditLog.findFirst({
        where: {
          orgId: orgA,
          action: "operations.message.send",
          entityId: fx.convLoad,
        },
        orderBy: { createdAt: "desc" },
        select: { route: true, userId: true, ip: true },
      });
      expect(audit?.route).toBe("POST /api/operations/inbox");
      expect(audit?.userId).toBe(officeUser);
      expect(audit?.ip).toBe("203.0.113.7");
    });

    it("REPLAYS the same requestId without writing a second message", async () => {
      const requestId = `${fx.run}-send-2`;
      const first = await withOrg(orgA, (tx) =>
        sendOperationsInboxMessage(
          office,
          { requestId, body: "Sent once.", conversationId: fx.convDirect },
          {},
          tx,
          new Date(T3.getTime() + 400_000)
        )
      );
      const second = await withOrg(orgA, (tx) =>
        sendOperationsInboxMessage(
          office,
          { requestId, body: "Sent once.", conversationId: fx.convDirect },
          {},
          tx,
          new Date(T3.getTime() + 500_000)
        )
      );

      expect(first.ok && first.replayed).toBe(false);
      expect(second.ok && second.replayed).toBe(true);
      expect(first.ok && second.ok && first.messageId).toBe(
        second.ok ? second.messageId : null
      );

      // Stored under the ACTOR-NAMESPACED key, never the raw client id.
      const written = await prisma.operationsMessage.count({
        where: { orgId: orgA, clientMutationId: `web:${officeUser}:${requestId}` },
      });
      expect(written).toBe(1);
      expect(
        await prisma.operationsMessage.count({
          where: { orgId: orgA, clientMutationId: requestId },
        })
      ).toBe(0);
    });

    it("refuses a conversation that is not in this org", async () => {
      const result = await withOrg(orgA, (tx) =>
        sendOperationsInboxMessage(
          office,
          {
            requestId: `${fx.run}-send-3`,
            body: "Should not land.",
            conversationId: fx.convForeign,
          },
          {},
          tx
        )
      );
      expect(result).toEqual({ ok: false, reason: "conversation_not_found" });
      const leaked = await prisma.operationsMessage.count({
        where: { conversationId: fx.convForeign, authorUserId: officeUser },
      });
      expect(leaked).toBe(0);
    });

    it("addresses a driver directly when no conversation is named", async () => {
      const result = await withOrg(orgA, (tx) =>
        sendOperationsInboxMessage(
          office,
          {
            requestId: `${fx.run}-send-4`,
            body: "Direct to driver.",
            driverId: driverA,
          },
          {},
          tx,
          new Date(T3.getTime() + 600_000)
        )
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      // scopeKey `driver:<id>` — the SAME conversation the direct thread uses.
      expect(result.conversationId).toBe(fx.convDirect);
      expect(result.targetDriverId).toBe(driverA);
    });

    it("refuses a driver that belongs to another tenant", async () => {
      const result = await withOrg(orgA, (tx) =>
        sendOperationsInboxMessage(
          office,
          {
            requestId: `${fx.run}-send-5`,
            body: "Cross-tenant driver.",
            driverId: driverB,
          },
          {},
          tx
        )
      );
      expect(result).toEqual({ ok: false, reason: "driver_not_found" });
    });
  });
});
