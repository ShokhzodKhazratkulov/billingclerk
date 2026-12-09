import { afterAll, beforeAll, describe, expect, it } from "vitest";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import {
  cleanupOperationsInbox,
  createOperationsInboxFixture,
  seedOperationsInbox,
  T2,
  T3,
} from "./operations-inbox.db-fixtures";
import {
  listOperationsInboxForOffice,
  readOperationsThread,
  readOperationsUnreadTotal,
  unreadCountsByConversation,
} from "./read";

/**
 * The web operations inbox READ path against a REAL PostgreSQL 18 database
 * (production's major, C-66). The write path — mark-read, the cursor semantics
 * and send — is `operations-inbox-write.db.test.ts`, on the same shared fixture;
 * the two were one file until it passed the 600-line ceiling.
 *
 * WHY THIS FILE EXISTS AND A MOCKED SUITE DOES NOT SUFFICE (C-20): the unread
 * count is one hand-written `$queryRaw` — a LEFT JOIN plus
 * `COALESCE(lastReadAt, '-infinity')` — and a mocked `$queryRaw` returns
 * whatever the test says, including for SQL that would not parse, would not
 * type-check against the columns, or would deserialize wrongly through the
 * driver adapter. Every assertion below rides on that statement actually
 * executing.
 *
 * WHAT IT PROVES ABOUT ISOLATION, PRECISELY: it connects as the migration
 * owner, which is BYPASSRLS, so the cross-org assertions here prove the
 * APP-LAYER scope (`where: { orgId }` + `withOrg`) and nothing about the
 * policy. The `tenant_isolation` policy itself is proven separately, as the
 * NOBYPASSRLS `rls_app` role, by `operations-inbox-rls.db.test.ts` and by the
 * psql probe recorded in the slice's report. Saying which of the two a test
 * covers is the whole point — a cross-tenant test run as a bypass role is the
 * classic guard that reads as protection while protecting nothing.
 *
 * NO WRITES HAPPEN IN THIS FILE, and the unread expectations depend on that:
 * no cursor is ever created here, so every seeded message the office user did
 * not write stays unread for the whole run.
 *
 * GATING: skips cleanly when DATABASE_URL is unset so a DB-less pipeline is
 * never blocked.
 */
const DB_URL = process.env.DATABASE_URL;
const fx = createOperationsInboxFixture();
const { orgA, orgB, officeUser, otherOfficeUser, driverA, office } = fx;

describe.skipIf(!DB_URL)("web operations inbox — reads on real PostgreSQL", () => {
  beforeAll(async () => {
    await seedOperationsInbox(fx);
  });

  afterAll(async () => {
    if (!DB_URL) return;
    await cleanupOperationsInbox(fx);
  });

  describe("the unread predicate (one raw statement, executed for real)", () => {
    it("counts messages the user did not write and has not read", async () => {
      const counts = await withOrg(orgA, (tx) =>
        unreadCountsByConversation(tx, orgA, officeUser, [fx.convLoad, fx.convDirect])
      );
      // convLoad holds two messages; the office user wrote one of them.
      expect(counts.get(fx.convLoad)).toBe(1);
      expect(counts.get(fx.convDirect)).toBe(1);
    });

    it("EXCLUDES the reader's own messages", async () => {
      // The other office user wrote convDirect's only message, so it is unread
      // for our office user and read-by-authorship for its author.
      const mine = await withOrg(orgA, (tx) =>
        unreadCountsByConversation(tx, orgA, otherOfficeUser, [fx.convDirect])
      );
      expect(mine.get(fx.convDirect)).toBeUndefined();
    });

    it("returns an empty map for an empty id list without touching SQL", async () => {
      const counts = await withOrg(orgA, (tx) =>
        unreadCountsByConversation(tx, orgA, officeUser, [])
      );
      expect(counts.size).toBe(0);
    });

    it("never counts another tenant's conversation, even when named explicitly", async () => {
      const counts = await withOrg(orgA, (tx) =>
        unreadCountsByConversation(tx, orgA, officeUser, [fx.convForeign])
      );
      expect(counts.get(fx.convForeign)).toBeUndefined();
    });
  });

  describe("list envelope", () => {
    it("returns this org's Active conversations, newest first, with previews", async () => {
      const envelope = await withOrg(orgA, (tx) =>
        listOperationsInboxForOffice(office, tx, T3)
      );
      const ids = envelope.conversations.map((c) => c.id);
      expect(ids).toEqual([fx.convLoad, fx.convDirect]);
      expect(ids).not.toContain(fx.convForeign);

      const load = envelope.conversations[0];
      expect(load.loadId).toBe(fx.loadA);
      expect(load.loadNumber).toBe(fx.loadNumber);
      expect(load.driverId).toBe(driverA);
      expect(load.driverName).toBe("Driver A");
      expect(load.status).toBe("Active");
      expect(load.messageCount).toBe(2);
      expect(load.lastMessage).toMatchObject({
        body: "Loaded, rolling now.",
        authorRole: "driver",
        authorDriverId: driverA,
      });
      expect(load.lastMessage?.createdAt).toBe(T2.toISOString());
      expect(envelope.generatedAt).toBe(T3.toISOString());
    });

    it("unreadTotal counts ACTIVE conversations only — an Archived one never reaches the badge", async () => {
      const envelope = await withOrg(orgA, (tx) =>
        listOperationsInboxForOffice(office, tx)
      );
      // The fixture's Archived threads carry unread messages of their own
      // (convCursor's, at CURSOR_MIDDLE). They must not be counted.
      expect(envelope.unreadTotal).toBe(2);
      const summed = envelope.conversations.reduce((n, c) => n + c.unreadCount, 0);
      expect(summed).toBe(2);
      // Everything Active fits on one page here.
      expect(envelope.hasMore).toBe(false);
    });

    it("the badge endpoint agrees with the list, by construction", async () => {
      const [envelope, badge] = await withOrg(orgA, async (tx) => [
        await listOperationsInboxForOffice(office, tx),
        await readOperationsUnreadTotal(office, tx),
      ]);
      expect(badge.unreadTotal).toBe(envelope.unreadTotal);
    });

    it("the same person in the other tenant sees only that tenant's thread", async () => {
      const envelope = await withOrg(orgB, (tx) =>
        listOperationsInboxForOffice({ ...office, orgId: orgB }, tx)
      );
      expect(envelope.conversations.map((c) => c.id)).toEqual([fx.convForeign]);
    });
  });

  describe("thread read", () => {
    it("returns the messages ASCENDING with `mine` set from the reader", async () => {
      const thread = await withOrg(orgA, (tx) =>
        readOperationsThread(office, tx, fx.convLoad)
      );
      expect(thread).not.toBeNull();
      const messages = thread?.messages ?? [];
      expect(messages.map((m) => m.body)).toEqual([
        "Any update on the pickup?",
        "Loaded, rolling now.",
      ]);
      expect(messages.map((m) => m.mine)).toEqual([true, false]);
      expect(messages[1].authorDriverId).toBe(driverA);
      expect(thread?.conversation.unreadCount).toBe(1);
    });

    it("returns NULL for a conversation in another tenant", async () => {
      const thread = await withOrg(orgA, (tx) =>
        readOperationsThread(office, tx, fx.convForeign)
      );
      expect(thread).toBeNull();
    });

    it("returns NULL for an id that does not exist at all — same answer", async () => {
      const thread = await withOrg(orgA, (tx) =>
        readOperationsThread(office, tx, `${fx.run}nosuchconv`)
      );
      expect(thread).toBeNull();
    });
  });

  /**
   * LAST in the file on purpose: it pushes the org past one page of Active
   * conversations, which every assertion above is written against.
   */
  describe("more Active conversations than one page", () => {
    it("counts unread ORG-WIDE, not just on the page, and says hasMore", async () => {
      // 99 filler threads NEWER than everything, plus one straggler OLDER than
      // everything holding the only new unread message. With 2 seeded + 99 + 1
      // = 102 Active, the straggler is off the 100-row page — and a
      // page-bounded total would silently omit its unread message, which is how
      // a badge of 2 ends up beside a thread showing 1 (C-73).
      const filler = Array.from({ length: 99 }, (_, i) => ({
        id: `${fx.run}fill${String(i).padStart(3, "0")}`,
        orgId: orgA,
        scopeKey: `fill:${i}:${fx.driverA}`,
        driverId: fx.driverA,
        subject: `Filler ${i}`,
        status: "Active",
        lastMessageAt: new Date(T3.getTime() + 60_000 + i * 1_000),
      }));
      const straggler = `${fx.run}straggler`;
      await prisma.operationsConversation.createMany({
        data: [
          ...filler,
          {
            id: straggler,
            orgId: orgA,
            scopeKey: `straggler:${fx.driverA}`,
            driverId: fx.driverA,
            subject: "Oldest thread",
            status: "Active",
            lastMessageAt: new Date("2020-01-01T00:00:00.000Z"),
          },
        ],
      });
      await fx.seedMessage({
        orgId: orgA,
        conversationId: straggler,
        authorUserId: fx.otherOfficeUser,
        authorRole: "dispatcher",
        body: "Unread, and off the page.",
        createdAt: new Date("2020-01-01T00:00:00.000Z"),
      });

      const [envelope, badge] = await withOrg(orgA, async (tx) => [
        await listOperationsInboxForOffice(office, tx),
        await readOperationsUnreadTotal(office, tx),
      ]);

      expect(envelope.conversations).toHaveLength(100);
      expect(envelope.hasMore).toBe(true);
      expect(envelope.conversations.map((c) => c.id)).not.toContain(straggler);

      // 2 from the seeded threads + 1 from the straggler nobody can see.
      expect(envelope.unreadTotal).toBe(3);
      expect(badge.unreadTotal).toBe(envelope.unreadTotal);

      // The page is 99 filler + convLoad, so BOTH convDirect and the straggler
      // fall off it — the visible sum is 1 against a real total of 3. That gap
      // is exactly the badge-says-0-thread-says-1 defect, now impossible.
      const summed = envelope.conversations.reduce((n, c) => n + c.unreadCount, 0);
      expect(summed).toBe(1);
      expect(envelope.unreadTotal).toBeGreaterThan(summed);
    });
  });
});
