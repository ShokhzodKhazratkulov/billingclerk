import { afterAll, beforeAll, describe, expect, it } from "vitest";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import {
  cleanupOperationsInbox,
  createOperationsInboxFixture,
  seedOperationsInbox,
  T3,
} from "./operations-inbox.db-fixtures";
import { sendOperationsInboxMessage } from "./send";

/**
 * The web office SEND, in the two places its addressing differs from the native
 * outbox's — against real PostgreSQL 18 (production's major, C-66).
 *
 *  1. The IDEMPOTENCY KEY is namespaced to the sending user. `clientMutationId`
 *     is unique per ORG, so a web client reusing an id another actor had
 *     already used was answered 200 {ok:true, replayed:true} carrying THEIR
 *     messageId — nothing written, no push, a delivered message on screen that
 *     does not exist (C-7).
 *  2. A THREAD-ADDRESSED REPLY takes its target from the conversation row, not
 *     from the thread's load. Re-deriving refused an unassigned load's thread
 *     with `target_required` and a reassigned one with `assignment_conflict` —
 *     refusals the operator cannot act on, since the schema forbids naming a
 *     target alongside a conversation — and rewrote the thread's subject.
 *
 * The cursor and the plain send cases are `operations-inbox-write.db.test.ts`;
 * the reads are `operations-inbox.db.test.ts`. All three share one fixture.
 *
 * GATING: skips cleanly when DATABASE_URL is unset.
 */
const DB_URL = process.env.DATABASE_URL;
const fx = createOperationsInboxFixture();
const { orgA, officeUser, driverA, office } = fx;

describe.skipIf(!DB_URL)("web operations inbox — reply addressing", () => {
  beforeAll(async () => {
    await seedOperationsInbox(fx);
  });

  afterAll(async () => {
    if (!DB_URL) return;
    await cleanupOperationsInbox(fx);
  });

  describe("the web idempotency key is namespaced to its actor", () => {
    it("does NOT replay another actor's requestId — it writes a new message", async () => {
      // The reproduction: `clientMutationId` is unique per ORG, so a web client
      // reusing an id a NATIVE outbox already used was answered
      // 200 {ok:true, replayed:true} with the other actor's messageId — nothing
      // written, no push sent, a delivered message on screen that did not exist.
      const collidingId = `${fx.run}-shared-id`;
      const native = await fx.seedMessage({
        orgId: orgA,
        conversationId: fx.convDirect,
        authorUserId: `${fx.run}nativeuser`,
        authorRole: "driver",
        body: "Sent from the phone.",
        createdAt: T3,
        clientMutationId: collidingId,
      });

      const result = await withOrg(orgA, (tx) =>
        sendOperationsInboxMessage(
          office,
          { requestId: collidingId, body: "From the office.", conversationId: fx.convDirect },
          {},
          tx,
          new Date(T3.getTime() + 700_000)
        )
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.replayed).toBe(false);
      expect(result.messageId).not.toBe(native.id);

      const written = await prisma.operationsMessage.findUniqueOrThrow({
        where: { id: result.messageId },
        select: { body: true, clientMutationId: true },
      });
      expect(written.body).toBe("From the office.");
      // The stored key carries the actor, so the two can never collide again.
      expect(written.clientMutationId).toBe(`web:${officeUser}:${collidingId}`);
    });

    it("still replays the SAME actor's repeat of the same requestId", async () => {
      const requestId = `${fx.run}-namespaced-replay`;
      const send = (at: Date) =>
        withOrg(orgA, (tx) =>
          sendOperationsInboxMessage(
            office,
            { requestId, body: "Once only.", conversationId: fx.convDirect },
            {},
            tx,
            at
          )
        );
      const first = await send(new Date(T3.getTime() + 800_000));
      const second = await send(new Date(T3.getTime() + 900_000));

      expect(first.ok && first.replayed).toBe(false);
      expect(second.ok && second.replayed).toBe(true);
      expect(first.ok && second.ok && first.messageId).toBe(
        second.ok ? second.messageId : null
      );
      const written = await prisma.operationsMessage.count({
        where: { orgId: orgA, clientMutationId: `web:${officeUser}:${requestId}` },
      });
      expect(written).toBe(1);
    });
  });

  describe("a thread-addressed reply never re-derives its target from the load", () => {
    it("succeeds on a thread whose load has been UNASSIGNED", async () => {
      // Re-deriving from the load answered `target_required` here — "Select an
      // assigned driver or load", for a reply the schema forbids naming one on.
      const result = await withOrg(orgA, (tx) =>
        sendOperationsInboxMessage(
          office,
          {
            requestId: `${fx.run}-reply-unassigned`,
            body: "Any news on this one?",
            conversationId: fx.convUnassignedLoad,
          },
          {},
          tx,
          new Date(T3.getTime() + 1_000_000)
        )
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.conversationId).toBe(fx.convUnassignedLoad);
      // The target is the THREAD's driver, which was never in doubt.
      expect(result.targetDriverId).toBe(driverA);
    });

    it("succeeds on a thread whose load has been REASSIGNED, and keeps its subject", async () => {
      // Re-deriving answered `assignment_conflict` here. And the derived subject
      // would have overwritten the thread's own.
      const before = await prisma.operationsConversation.findUniqueOrThrow({
        where: { id: fx.convReassignedLoad },
        select: { subject: true, status: true },
      });
      expect(before.status).toBe("Archived");

      const result = await withOrg(orgA, (tx) =>
        sendOperationsInboxMessage(
          office,
          {
            requestId: `${fx.run}-reply-reassigned`,
            body: "Reopening this thread.",
            conversationId: fx.convReassignedLoad,
          },
          {},
          tx,
          new Date(T3.getTime() + 1_100_000)
        )
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.targetDriverId).toBe(driverA);

      const after = await prisma.operationsConversation.findUniqueOrThrow({
        where: { id: fx.convReassignedLoad },
        select: { subject: true, status: true, lastMessageAt: true },
      });
      expect(after.subject).toBe(before.subject);
      // A reply REOPENS an archived thread.
      expect(after.status).toBe("Active");
      expect(after.lastMessageAt?.toISOString()).toBe(
        new Date(T3.getTime() + 1_100_000).toISOString()
      );
    });

    it("the NATIVE driver+load path still refuses an assignment_conflict", async () => {
      // The reply path is a second entry point, not a loosening of the first:
      // addressing the reassigned load AND driver A explicitly is still wrong.
      const result = await withOrg(orgA, (tx) =>
        sendOperationsInboxMessage(
          office,
          {
            requestId: `${fx.run}-derived-conflict`,
            body: "Driver and load disagree.",
            driverId: driverA,
            loadId: fx.reassignedLoad,
          },
          {},
          tx
        )
      );
      expect(result).toEqual({ ok: false, reason: "assignment_conflict" });
    });

    it("still refuses a reply when the thread's driver is no longer Active", async () => {
      await prisma.driver.update({
        where: { id: driverA },
        data: { status: "Inactive" },
      });
      try {
        const result = await withOrg(orgA, (tx) =>
          sendOperationsInboxMessage(
            office,
            {
              requestId: `${fx.run}-reply-inactive`,
              body: "Nobody to send this to.",
              conversationId: fx.convUnassignedLoad,
            },
            {},
            tx
          )
        );
        expect(result).toEqual({ ok: false, reason: "driver_not_found" });
      } finally {
        await prisma.driver.update({
          where: { id: driverA },
          data: { status: "Active" },
        });
      }
    });
  });
});
