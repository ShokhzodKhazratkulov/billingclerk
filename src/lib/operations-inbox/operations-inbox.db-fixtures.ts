/**
 * TEST-ONLY fixtures for the operations-inbox DB suites.
 *
 * NOT a `*.test.ts` file on purpose: vitest's `include` is `src/**\/*.test.ts`,
 * so a helper named that way would be COLLECTED and report zero tests — which
 * this repo treats as a failure, not a pass (DEFECT_LOG C-35). It is also not
 * reachable from any route or component, so it never enters a bundle.
 *
 * It exists because `operations-inbox.db.test.ts` grew past the 600-line
 * ceiling once the cursor-semantics cases landed. The read cases and the write
 * cases now live in two files that share exactly one seed and one cleanup —
 * duplicating the seed into both would have been two fixtures drifting apart,
 * which is the whole reason the standard has a ceiling in the first place.
 *
 * EVERY id is derived from a per-CALL `run` token (pid + clock + random), so
 * the two suites run against the same database concurrently without ever
 * touching each other's rows.
 */
import { randomUUID } from "node:crypto";
import prisma from "@/lib/db";
import type { MobileContext } from "@/lib/mobile/context";
import { deleteLoadsWithP6Mirrors } from "../../../tests/helpers/p6-cleanup";

/** Seed timeline for the two Active threads. */
export const T0 = new Date("2026-09-10T12:00:00.000Z");
export const T1 = new Date("2026-09-10T12:05:00.000Z");
export const T2 = new Date("2026-09-10T12:10:00.000Z");
export const T3 = new Date("2026-09-10T12:15:00.000Z");

/** Cursor-semantics timeline. LATE is later than every seeded message, which is
 *  what lets the never-backwards case plant a cursor the messages cannot reach. */
export const CURSOR_MIDDLE = new Date("2026-09-10T13:30:00.000Z");
export const CURSOR_LATE = new Date("2026-09-10T14:00:00.000Z");

/**
 * The IN-FLIGHT pair. A message is STAMPED when its transaction starts and
 * becomes VISIBLE when that transaction commits: `INFLIGHT_LATE_ARRIVAL` is
 * stamped before an operator's ~10:05 click and lands after it. A wall-clock
 * cursor swallows it forever; a newest-visible-message cursor cannot.
 */
export const INFLIGHT_SEEDED = new Date("2026-09-10T10:00:00.000Z");
export const INFLIGHT_LATE_ARRIVAL = new Date("2026-09-10T10:04:59.000Z");

export interface SeedMessageInput {
  orgId: string;
  conversationId: string;
  authorUserId: string;
  authorDriverId?: string | null;
  authorRole: string;
  body: string;
  createdAt: Date;
  /** The org-unique idempotency key, when a case needs to collide with one. */
  clientMutationId?: string;
}

export interface OperationsInboxFixture {
  run: string;
  orgA: string;
  orgB: string;
  officeUser: string;
  otherOfficeUser: string;
  driverUser: string;
  driverA: string;
  driverB: string;
  loadA: string;
  loadNumber: string;
  /** One load-scoped and one driver-scoped thread in org A. */
  convLoad: string;
  convDirect: string;
  /** The OTHER tenant's thread — the negative control for every scope check. */
  convForeign: string;
  /**
   * A thread for the cursor-semantics cases only. Seeded ARCHIVED on purpose:
   * those cases are about the CURSOR, and a third Active row would silently
   * change the list-window assertions. `unreadCountsByConversation` takes
   * explicit ids and does not filter by status, so the predicate exercised
   * through it is byte-for-byte the one the list uses.
   */
  convCursor: string;
  /** Archived, and deliberately left with ZERO messages: the empty-thread case. */
  convEmpty: string;
  /** Archived, for the in-flight case — its messages are written by the test. */
  convInflight: string;
  /**
   * A load thread whose load is UNASSIGNED, and one whose load has been
   * REASSIGNED to a second driver. Both are the shapes that made a reply-by-
   * conversation refuse with an unactionable 409 while the target was re-derived
   * from the load instead of read off the thread.
   */
  convUnassignedLoad: string;
  convReassignedLoad: string;
  unassignedLoad: string;
  reassignedLoad: string;
  /** The driver the reassigned load now belongs to — NOT the thread's driver. */
  driverC: string;
  /** The requesting office actor — a dispatcher in org A, with NO driverId. */
  office: MobileContext;
  seedMessage(input: SeedMessageInput): Promise<{ id: string }>;
}

export function createOperationsInboxFixture(): OperationsInboxFixture {
  const run = `opsinbox${process.pid}${Date.now()}${randomUUID().slice(0, 8)}`.replace(
    /-/g,
    ""
  );
  const orgA = `${run}orga`;
  const officeUser = `${run}useroffice`;
  let messageSeq = 0;

  return {
    run,
    orgA,
    orgB: `${run}orgb`,
    officeUser,
    otherOfficeUser: `${run}userother`,
    driverUser: `${run}driveruser`,
    driverA: `${run}drva`,
    driverB: `${run}drvb`,
    loadA: `${run}loada`,
    loadNumber: `${run}-L1`,
    convLoad: `${run}convload`,
    convDirect: `${run}convdirect`,
    convForeign: `${run}convforeign`,
    convCursor: `${run}convcursor`,
    convEmpty: `${run}convempty`,
    convInflight: `${run}convinflight`,
    convUnassignedLoad: `${run}convunassigned`,
    convReassignedLoad: `${run}convreassigned`,
    unassignedLoad: `${run}loadunassigned`,
    reassignedLoad: `${run}loadreassigned`,
    driverC: `${run}drvc`,
    office: {
      userId: officeUser,
      email: `${run}@example.test`,
      orgId: orgA,
      role: "dispatcher",
      driverId: null,
    },
    async seedMessage(input: SeedMessageInput) {
      messageSeq += 1;
      return prisma.operationsMessage.create({
        data: {
          id: `${run}msg${messageSeq}`,
          orgId: input.orgId,
          conversationId: input.conversationId,
          authorUserId: input.authorUserId,
          authorDriverId: input.authorDriverId ?? null,
          authorRole: input.authorRole,
          authorName: input.authorRole === "driver" ? "Driver A" : "Dispatch Desk",
          body: input.body,
          clientMutationId: input.clientMutationId ?? null,
          createdAt: input.createdAt,
        },
        select: { id: true },
      });
    },
  };
}

export async function seedOperationsInbox(fx: OperationsInboxFixture): Promise<void> {
  await prisma.organization.createMany({
    data: [
      { id: fx.orgA, name: `Ops inbox A ${fx.run}` },
      { id: fx.orgB, name: `Ops inbox B ${fx.run}` },
    ],
  });
  await prisma.user.createMany({
    data: [
      { id: fx.officeUser, email: `${fx.run}-office@example.test`, name: "Dispatch Desk" },
      { id: fx.otherOfficeUser, email: `${fx.run}-other@example.test`, name: "Other Desk" },
    ],
  });
  await prisma.driver.createMany({
    data: [
      { id: fx.driverA, orgId: fx.orgA, name: "Driver A" },
      { id: fx.driverB, orgId: fx.orgB, name: "Driver B" },
      { id: fx.driverC, orgId: fx.orgA, name: "Driver C" },
    ],
  });
  await prisma.userOrganization.createMany({
    data: [
      // The same person is a dispatcher in BOTH tenants — the shape that makes
      // an unscoped read leak rather than merely 404.
      { id: `${fx.run}mema`, userId: fx.officeUser, orgId: fx.orgA, role: "dispatcher", status: "active" },
      { id: `${fx.run}memb`, userId: fx.officeUser, orgId: fx.orgB, role: "dispatcher", status: "active" },
      { id: `${fx.run}memc`, userId: fx.otherOfficeUser, orgId: fx.orgA, role: "dispatcher", status: "active" },
    ],
  });
  await prisma.load.create({
    data: {
      id: fx.loadA,
      orgId: fx.orgA,
      loadNumber: fx.loadNumber,
      origin: "Dallas TX",
      destination: "Miami FL",
      customerName: "Ops inbox broker",
      driverId: fx.driverA,
      status: "InTransit",
    },
  });
  // The two shapes a reply-by-conversation used to break on: a load with NO
  // driver, and one whose driver is no longer the thread's driver.
  await prisma.load.create({
    data: {
      id: fx.unassignedLoad,
      orgId: fx.orgA,
      loadNumber: `${fx.run}-L2`,
      origin: "Reno NV",
      destination: "Boise ID",
      customerName: "Ops inbox broker",
      driverId: null,
      status: "Pending",
    },
  });
  await prisma.load.create({
    data: {
      id: fx.reassignedLoad,
      orgId: fx.orgA,
      loadNumber: `${fx.run}-L3`,
      origin: "Tulsa OK",
      destination: "Fargo ND",
      customerName: "Ops inbox broker",
      driverId: fx.driverC,
      status: "InTransit",
    },
  });
  await prisma.operationsConversation.createMany({
    data: [
      {
        id: fx.convLoad,
        orgId: fx.orgA,
        scopeKey: `load:${fx.loadA}:driver:${fx.driverA}`,
        loadId: fx.loadA,
        driverId: fx.driverA,
        subject: "Load thread",
        status: "Active",
        lastMessageAt: T2,
      },
      {
        id: fx.convDirect,
        orgId: fx.orgA,
        scopeKey: `driver:${fx.driverA}`,
        driverId: fx.driverA,
        subject: "Direct thread",
        status: "Active",
        lastMessageAt: T1,
      },
      {
        id: fx.convForeign,
        orgId: fx.orgB,
        scopeKey: `driver:${fx.driverB}`,
        driverId: fx.driverB,
        subject: "Other tenant thread",
        status: "Active",
        lastMessageAt: T2,
      },
      {
        id: fx.convCursor,
        orgId: fx.orgA,
        // NOT `driver:<id>` — that scopeKey belongs to convDirect, and the send
        // cases resolve a driver-addressed send by it.
        scopeKey: `cursor:${fx.driverA}`,
        driverId: fx.driverA,
        subject: "Cursor semantics thread",
        status: "Archived",
        lastMessageAt: T2,
      },
      {
        id: fx.convEmpty,
        orgId: fx.orgA,
        scopeKey: `empty:${fx.driverA}`,
        driverId: fx.driverA,
        subject: "Empty thread",
        status: "Archived",
        lastMessageAt: null,
      },
      {
        id: fx.convInflight,
        orgId: fx.orgA,
        scopeKey: `inflight:${fx.driverA}`,
        driverId: fx.driverA,
        subject: "In-flight thread",
        status: "Archived",
        lastMessageAt: null,
      },
      {
        id: fx.convUnassignedLoad,
        orgId: fx.orgA,
        scopeKey: `load:${fx.unassignedLoad}:driver:${fx.driverA}`,
        loadId: fx.unassignedLoad,
        driverId: fx.driverA,
        subject: "Unassigned load thread",
        // Archived like the other extras: an additional ACTIVE row would change
        // the read suite's list-window assertions, and replying must reopen it
        // anyway — which is itself part of what the reply case measures.
        status: "Archived",
        lastMessageAt: T0,
      },
      {
        id: fx.convReassignedLoad,
        orgId: fx.orgA,
        // The thread's driver is A; the LOAD now belongs to C.
        scopeKey: `load:${fx.reassignedLoad}:driver:${fx.driverA}`,
        loadId: fx.reassignedLoad,
        driverId: fx.driverA,
        subject: "Reassigned load thread",
        // Archived on purpose: replying must reopen it AND keep this subject.
        status: "Archived",
        lastMessageAt: T0,
      },
    ],
  });

  // convLoad: one driver message (unread for the office user) and one the
  // office user wrote himself (never unread).
  await fx.seedMessage({
    orgId: fx.orgA,
    conversationId: fx.convLoad,
    authorUserId: fx.officeUser,
    authorRole: "dispatcher",
    body: "Any update on the pickup?",
    createdAt: T0,
  });
  await fx.seedMessage({
    orgId: fx.orgA,
    conversationId: fx.convLoad,
    authorUserId: fx.driverUser,
    authorDriverId: fx.driverA,
    authorRole: "driver",
    body: "Loaded, rolling now.",
    createdAt: T2,
  });
  // convDirect: one message, from the OTHER office user.
  await fx.seedMessage({
    orgId: fx.orgA,
    conversationId: fx.convDirect,
    authorUserId: fx.otherOfficeUser,
    authorRole: "dispatcher",
    body: "Called the yard.",
    createdAt: T1,
  });
  // The other tenant's traffic — must never be counted for org A.
  await fx.seedMessage({
    orgId: fx.orgB,
    conversationId: fx.convForeign,
    authorUserId: `${fx.run}foreignuser`,
    authorRole: "driver",
    body: "Other tenant message",
    createdAt: T2,
  });
  // convCursor: one message BETWEEN the two cursor timestamps the monotonicity
  // case uses, so a cursor dragged backwards would make it unread again — that
  // is what the case measures.
  await fx.seedMessage({
    orgId: fx.orgA,
    conversationId: fx.convCursor,
    authorUserId: fx.otherOfficeUser,
    authorRole: "dispatcher",
    body: "Written between the two cursor stamps.",
    createdAt: CURSOR_MIDDLE,
  });
}

export async function cleanupOperationsInbox(
  fx: OperationsInboxFixture
): Promise<void> {
  const orgs = [fx.orgA, fx.orgB];
  // Explicit order: the conversation→driver FK is RESTRICT, so an org-level
  // cascade is not a safe cleanup.
  await prisma.operationsConversationRead.deleteMany({ where: { orgId: { in: orgs } } });
  await prisma.operationsMessage.deleteMany({ where: { orgId: { in: orgs } } });
  await prisma.operationsConversation.deleteMany({ where: { orgId: { in: orgs } } });
  await prisma.auditLog.deleteMany({ where: { orgId: { in: orgs } } });
  // The P6 mirror triggers on "Load" auto-create an Order and its Vehicles, and
  // Vehicle→Load is ON DELETE RESTRICT, so an ad-hoc Load delete is refused
  // (measured, and the reason `defect-guards.test.ts` bans a direct one). The
  // reviewed helper owns that order.
  for (const orgId of orgs) {
    await deleteLoadsWithP6Mirrors(prisma, orgId);
  }
  await prisma.driver.deleteMany({ where: { orgId: { in: orgs } } });
  await prisma.userOrganization.deleteMany({ where: { orgId: { in: orgs } } });
  await prisma.user.deleteMany({
    where: { id: { in: [fx.officeUser, fx.otherOfficeUser] } },
  });
  await prisma.organization.deleteMany({ where: { id: { in: orgs } } });
}
