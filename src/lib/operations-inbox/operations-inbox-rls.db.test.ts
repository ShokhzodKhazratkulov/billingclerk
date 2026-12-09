import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import type { MobileContext } from "@/lib/mobile/context";
import { markOperationsConversationRead } from "./mark-read";
import { listOperationsInboxForOffice, unreadCountsByConversation } from "./read";

/**
 * The web operations inbox UNDER THE ROLE PRODUCTION ACTUALLY USES.
 *
 * `operations-inbox.db.test.ts` connects as the migration owner, which is
 * BYPASSRLS: it proves the app-layer scope and the SQL, and NOTHING about the
 * `tenant_isolation` policy. Production connects as `rls_app` (NOBYPASSRLS),
 * and `OperationsConversationRead` holds ZERO rows there — so the first real
 * cursor write after this deploy is the first time that INSERT ever meets the
 * policy's WITH CHECK, and the first time the unread LEFT JOIN is ever
 * evaluated under a policy on BOTH of its tables. That is exactly the situation
 * in which a wrong assumption 500s an operator instead of a test (C-20/C-6).
 *
 * The transaction wrapper mirrors `src/lib/with-org.ts` — the same
 * parameterized `set_config`, the same 15s/5s budgets — because that is what
 * the routes use.
 *
 * GATING: both URLs. DATABASE_URL (owner) seeds; RLS_APP_DATABASE_URL is the
 * NOBYPASSRLS role. A local docker gate needs the `rls_app` GRANTs applied once
 * (docs/RLS_ACTIVATION.md §1) — without them every query here fails on
 * permission, not on policy.
 */
const OWNER_URL = process.env.DATABASE_URL;
const APP_URL = process.env.RLS_APP_DATABASE_URL;

const RUN = `opsrls${process.pid}${Date.now()}${randomUUID().slice(0, 8)}`.replace(
  /-/g,
  ""
);
const ORG_A = `${RUN}orga`;
const ORG_B = `${RUN}orgb`;
const USER_ID = `${RUN}user`;
const DRIVER_A = `${RUN}drva`;
const DRIVER_B = `${RUN}drvb`;
const CONV_A = `${RUN}conva`;
const CONV_B = `${RUN}convb`;

const actor: MobileContext = {
  userId: USER_ID,
  email: `${RUN}@example.test`,
  orgId: ORG_A,
  role: "dispatcher",
  driverId: null,
};

describe.skipIf(!OWNER_URL || !APP_URL)(
  "operations inbox through the NOBYPASSRLS app role",
  () => {
    let ownerPool: pg.Pool;
    let appPool: pg.Pool;
    let owner: PrismaClient;
    let app: PrismaClient;

    /** with-org.ts's transaction, reproduced. */
    function withOrgApp<T>(
      orgId: string,
      fn: (tx: Prisma.TransactionClient) => Promise<T>
    ): Promise<T> {
      return app.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
          return fn(tx);
        },
        { timeout: 15_000, maxWait: 5_000 }
      );
    }

    beforeAll(async () => {
      ownerPool = new pg.Pool({ connectionString: OWNER_URL, max: 4 });
      appPool = new pg.Pool({ connectionString: APP_URL, max: 4 });
      owner = new PrismaClient({ adapter: new PrismaPg(ownerPool) });
      app = new PrismaClient({ adapter: new PrismaPg(appPool) });

      await owner.organization.createMany({
        data: [
          { id: ORG_A, name: `Ops RLS A ${RUN}` },
          { id: ORG_B, name: `Ops RLS B ${RUN}` },
        ],
      });
      await owner.user.create({
        data: { id: USER_ID, email: `${RUN}@example.test`, name: "Dispatch Desk" },
      });
      await owner.driver.createMany({
        data: [
          { id: DRIVER_A, orgId: ORG_A, name: "Driver A" },
          { id: DRIVER_B, orgId: ORG_B, name: "Driver B" },
        ],
      });
      await owner.userOrganization.createMany({
        data: [
          { id: `${RUN}mema`, userId: USER_ID, orgId: ORG_A, role: "dispatcher", status: "active" },
          { id: `${RUN}memb`, userId: USER_ID, orgId: ORG_B, role: "dispatcher", status: "active" },
        ],
      });
      await owner.operationsConversation.createMany({
        data: [
          {
            id: CONV_A,
            orgId: ORG_A,
            scopeKey: `driver:${DRIVER_A}`,
            driverId: DRIVER_A,
            subject: "Tenant A thread",
            status: "Active",
            lastMessageAt: new Date("2026-09-10T12:00:00.000Z"),
          },
          {
            id: CONV_B,
            orgId: ORG_B,
            scopeKey: `driver:${DRIVER_B}`,
            driverId: DRIVER_B,
            subject: "Tenant B thread",
            status: "Active",
            lastMessageAt: new Date("2026-09-10T12:00:00.000Z"),
          },
        ],
      });
      await owner.operationsMessage.createMany({
        data: [
          {
            id: `${RUN}msga`,
            orgId: ORG_A,
            conversationId: CONV_A,
            authorUserId: `${RUN}drvuser`,
            authorDriverId: DRIVER_A,
            authorRole: "driver",
            authorName: "Driver A",
            body: "Tenant A message",
            createdAt: new Date("2026-09-10T12:00:00.000Z"),
          },
          {
            id: `${RUN}msgb`,
            orgId: ORG_B,
            conversationId: CONV_B,
            authorUserId: `${RUN}drvuserb`,
            authorDriverId: DRIVER_B,
            authorRole: "driver",
            authorName: "Driver B",
            body: "Tenant B message",
            createdAt: new Date("2026-09-10T12:00:00.000Z"),
          },
        ],
      });
    });

    afterAll(async () => {
      if (!OWNER_URL || !APP_URL) return;
      await owner?.operationsConversationRead.deleteMany({
        where: { orgId: { in: [ORG_A, ORG_B] } },
      });
      await owner?.operationsMessage.deleteMany({
        where: { orgId: { in: [ORG_A, ORG_B] } },
      });
      await owner?.operationsConversation.deleteMany({
        where: { orgId: { in: [ORG_A, ORG_B] } },
      });
      await owner?.driver.deleteMany({ where: { orgId: { in: [ORG_A, ORG_B] } } });
      await owner?.userOrganization.deleteMany({
        where: { orgId: { in: [ORG_A, ORG_B] } },
      });
      await owner?.user.deleteMany({ where: { id: USER_ID } });
      await owner?.organization.deleteMany({ where: { id: { in: [ORG_A, ORG_B] } } });
      await app?.$disconnect();
      await owner?.$disconnect();
      await appPool?.end();
      await ownerPool?.end();
    });

    it("connects as a NOBYPASSRLS, non-superuser role", async () => {
      const rows = await app.$queryRaw<
        Array<{ user: string; bypass: boolean; isSuper: boolean }>
      >`SELECT current_user AS "user", rolbypassrls AS "bypass", rolsuper AS "isSuper"
          FROM pg_roles WHERE rolname = current_user`;
      expect(rows[0]?.bypass).toBe(false);
      expect(rows[0]?.isSuper).toBe(false);
    });

    it("sees ZERO cursor rows with NO GUC — deny by default", async () => {
      await owner.operationsConversationRead.create({
        data: {
          id: `${RUN}readseed`,
          orgId: ORG_A,
          conversationId: CONV_A,
          userId: USER_ID,
          lastReadAt: new Date("2026-09-10T11:00:00.000Z"),
        },
      });
      const rows = await app.operationsConversationRead.findMany({
        where: { conversationId: CONV_A },
      });
      expect(rows).toEqual([]);
    });

    it("runs the raw unread statement under the policy and counts tenant A only", async () => {
      const counts = await withOrgApp(ORG_A, (tx) =>
        unreadCountsByConversation(tx, ORG_A, USER_ID, [CONV_A, CONV_B])
      );
      expect(counts.get(CONV_A)).toBe(1);
      // Named explicitly and still invisible — the policy, not the app filter.
      expect(counts.get(CONV_B)).toBeUndefined();
    });

    it("lists only tenant A's conversations under tenant A's GUC", async () => {
      const envelope = await withOrgApp(ORG_A, (tx) =>
        listOperationsInboxForOffice(actor, tx)
      );
      expect(envelope.conversations.map((c) => c.id)).toEqual([CONV_A]);
      expect(envelope.unreadTotal).toBe(1);
    });

    it("WRITES a cursor through the policy's WITH CHECK", async () => {
      // The cursor write is one raw INSERT … SELECT … ON CONFLICT: the SELECT
      // half is governed by tenant_isolation's USING and the INSERT half by its
      // WITH CHECK, so this is the first time both meet the real policy.
      const marked = await withOrgApp(ORG_A, (tx) =>
        markOperationsConversationRead(actor, tx, CONV_A)
      );
      expect(marked).toBe(true);

      const counts = await withOrgApp(ORG_A, (tx) =>
        unreadCountsByConversation(tx, ORG_A, USER_ID, [CONV_A])
      );
      expect(counts.get(CONV_A)).toBeUndefined();
    });

    it("cannot mark another tenant's conversation read", async () => {
      const marked = await withOrgApp(ORG_A, (tx) =>
        markOperationsConversationRead(actor, tx, CONV_B)
      );
      expect(marked).toBe(false);
      const leaked = await owner.operationsConversationRead.count({
        where: { conversationId: CONV_B },
      });
      expect(leaked).toBe(0);
    });
  }
);
