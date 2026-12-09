import "server-only";

import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { logAction } from "@/lib/audit";
import type { MobileContext } from "@/lib/mobile/context";
import type { OperationsMessageInput } from "@/lib/mobile/operations-contract";

type Db = Prisma.TransactionClient;

const OFFICE_ROLES = new Set(["owner", "admin", "dispatcher"]);

export type SendOperationsMessageResult =
  | {
      ok: true;
      conversationId: string;
      messageId: string;
      targetDriverId: string;
      replayed: boolean;
    }
  | {
      ok: false;
      reason:
        | "forbidden"
        | "target_required"
        | "driver_not_found"
        | "load_not_found"
        | "assignment_conflict"
        | "idempotency_collision";
    };

export async function listOperationsInbox(actor: MobileContext, tx: Db) {
  const permitted =
    OFFICE_ROLES.has(actor.role) ||
    (actor.role === "driver" && actor.driverId !== null);
  if (!permitted) return null;

  const conversations = await tx.operationsConversation.findMany({
    where: {
      orgId: actor.orgId,
      ...(actor.driverId ? { driverId: actor.driverId } : {}),
      status: "Active",
    },
    orderBy: [{ lastMessageAt: "desc" }, { updatedAt: "desc" }],
    take: 100,
    select: {
      id: true,
      loadId: true,
      driverId: true,
      subject: true,
      lastMessageAt: true,
      driver: { select: { name: true } },
      load: { select: { loadNumber: true } },
      messages: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: 100,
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
    },
  });

  return conversations.map((conversation) => ({
    id: conversation.id,
    loadId: conversation.loadId,
    loadNumber: conversation.load?.loadNumber ?? null,
    driverId: conversation.driverId,
    driverName: conversation.driver.name,
    subject: conversation.subject,
    lastMessageAt: conversation.lastMessageAt,
    messages: conversation.messages,
  }));
}

/**
 * One send path, now reached by TWO transports: the native outbox and the web
 * office inbox. Everything about the rules — who may send, how a load resolves
 * to a driver, the idempotent replay, the conversation upsert — is identical;
 * the only thing that differs is which HTTP route the audit row should name.
 *
 * `metadata.route` is therefore OPTIONAL and defaults to the exact string this
 * function hard-coded before the web caller existed, so the native route's
 * behaviour (including its AuditLog rows) is byte-identical to before. The
 * default is pinned by a test that asserts the literal, not the constant.
 */
export async function sendOperationsMessage(
  actor: MobileContext,
  input: OperationsMessageInput,
  metadata: { ip?: string; userAgent?: string; route?: string },
  tx: Db,
  now: Date = new Date()
): Promise<SendOperationsMessageResult> {
  const isOffice = OFFICE_ROLES.has(actor.role);
  const isDriver = actor.role === "driver" && actor.driverId !== null;
  if (!isOffice && !isDriver) return { ok: false, reason: "forbidden" };

  const lockKey = `${actor.orgId}:operations-message:${input.requestId}`;
  await takeAdvisoryXactLock(tx, lockKey);

  let driverId = isDriver ? actor.driverId : input.driverId ?? null;
  let load:
    | {
        id: string;
        loadNumber: string | null;
        origin: string;
        destination: string;
        driverId: string | null;
      }
    | null = null;

  if (input.loadId) {
    load = await tx.load.findFirst({
      where: { id: input.loadId, orgId: actor.orgId },
      select: {
        id: true,
        loadNumber: true,
        origin: true,
        destination: true,
        driverId: true,
      },
    });
    if (!load) return { ok: false, reason: "load_not_found" };
    if (!load.driverId) return { ok: false, reason: "target_required" };
    if (driverId && driverId !== load.driverId) {
      return { ok: false, reason: "assignment_conflict" };
    }
    driverId = load.driverId;
  }

  if (!driverId) return { ok: false, reason: "target_required" };
  if (isDriver && driverId !== actor.driverId) {
    return { ok: false, reason: "forbidden" };
  }

  const driver = await tx.driver.findFirst({
    where: { id: driverId, orgId: actor.orgId, status: "Active" },
    select: { id: true, name: true },
  });
  if (!driver) return { ok: false, reason: "driver_not_found" };

  if (isDriver && load && load.driverId !== actor.driverId) {
    return { ok: false, reason: "forbidden" };
  }

  return appendOperationsMessage(
    actor,
    {
      mode: "derived",
      scopeKey: load
        ? `load:${load.id}:driver:${driver.id}`
        : `driver:${driver.id}`,
      subject: load
        ? `${load.loadNumber ?? "Load"}: ${load.origin} → ${load.destination}`
        : `Dispatch · ${driver.name}`,
      loadId: load?.id ?? null,
      driverId: driver.id,
      driverName: driver.name,
    },
    input,
    metadata,
    tx,
    now
  );
}

/** A conversation the CALLER has already resolved and org-scoped. */
export interface ResolvedOperationsConversation {
  id: string;
  scopeKey: string;
  driverId: string;
}

/**
 * Append to a conversation the caller already holds — the reply path.
 *
 * NOT on the mobile wire, and deliberately so: the native outbox only ever
 * addresses a driver or a load, and this function exists for the surface that
 * addresses a THREAD. `sendOperationsMessage` above is untouched by it.
 *
 * WHY A SECOND ENTRY POINT RATHER THAN A `conversationId` INPUT: re-deriving a
 * thread's target from its load is wrong once the thread exists. A load thread
 * whose load has since been UNASSIGNED would answer `target_required` ("Select
 * an assigned driver or load") to a reply that named neither, and one whose
 * load was REASSIGNED would answer `assignment_conflict` — two refusals the
 * replying operator cannot act on, for a thread whose driver has never been in
 * doubt. The conversation row already names its driver; that is the target.
 *
 * It also does NOT touch `subject`. The derived subject belongs to the moment
 * the thread was opened; re-deriving it on every reply would rewrite an
 * archived thread's title from a load whose lane may since have changed.
 *
 * The driver must still be Active in the org (`driver_not_found` otherwise) —
 * a reply to a deactivated driver's thread has nowhere to go.
 */
export async function sendOperationsMessageToConversation(
  actor: MobileContext,
  conversation: ResolvedOperationsConversation,
  input: OperationsMessageInput,
  metadata: { ip?: string; userAgent?: string; route?: string },
  tx: Db,
  now: Date = new Date()
): Promise<SendOperationsMessageResult> {
  const isOffice = OFFICE_ROLES.has(actor.role);
  const isDriver = actor.role === "driver" && actor.driverId !== null;
  if (!isOffice && !isDriver) return { ok: false, reason: "forbidden" };
  // A driver may only ever speak in their own thread.
  if (isDriver && conversation.driverId !== actor.driverId) {
    return { ok: false, reason: "forbidden" };
  }

  await takeAdvisoryXactLock(
    tx,
    `${actor.orgId}:operations-message:${input.requestId}`
  );

  const driver = await tx.driver.findFirst({
    where: { id: conversation.driverId, orgId: actor.orgId, status: "Active" },
    select: { id: true, name: true },
  });
  if (!driver) return { ok: false, reason: "driver_not_found" };

  return appendOperationsMessage(
    actor,
    {
      mode: "resolved",
      conversationId: conversation.id,
      scopeKey: conversation.scopeKey,
      driverId: driver.id,
      driverName: driver.name,
    },
    input,
    metadata,
    tx,
    now
  );
}

/** Where the message is going, once every rule that decides it has run. */
type AppendTarget =
  | {
      mode: "derived";
      scopeKey: string;
      subject: string;
      loadId: string | null;
      driverId: string;
      driverName: string;
    }
  | {
      mode: "resolved";
      conversationId: string;
      scopeKey: string;
      driverId: string;
      driverName: string;
    };

/**
 * The MESSAGE-APPEND CORE, shared by both entry points: the idempotent replay
 * check, the conversation touch, the row, and the audit receipt. Extracted so
 * the reply path cannot drift from the outbox path on any of them (C-17/C-73) —
 * only the way the target was decided differs, and that is the argument.
 *
 * The caller has already taken the advisory lock on `requestId`, so the replay
 * lookup below is safe against a concurrent sibling.
 */
async function appendOperationsMessage(
  actor: MobileContext,
  target: AppendTarget,
  input: OperationsMessageInput,
  metadata: { ip?: string; userAgent?: string; route?: string },
  tx: Db,
  now: Date
): Promise<SendOperationsMessageResult> {
  const isDriver = actor.role === "driver" && actor.driverId !== null;

  const replay = await tx.operationsMessage.findFirst({
    where: { orgId: actor.orgId, clientMutationId: input.requestId },
    select: {
      id: true,
      body: true,
      conversation: { select: { id: true, scopeKey: true, driverId: true } },
    },
  });
  if (replay) {
    if (
      replay.body !== input.body ||
      replay.conversation.scopeKey !== target.scopeKey
    ) {
      return { ok: false, reason: "idempotency_collision" };
    }
    return {
      ok: true,
      conversationId: replay.conversation.id,
      messageId: replay.id,
      targetDriverId: replay.conversation.driverId,
      replayed: true,
    };
  }

  const conversation =
    target.mode === "derived"
      ? await tx.operationsConversation.upsert({
          where: { orgId_scopeKey: { orgId: actor.orgId, scopeKey: target.scopeKey } },
          create: {
            orgId: actor.orgId,
            scopeKey: target.scopeKey,
            loadId: target.loadId,
            driverId: target.driverId,
            subject: target.subject,
            lastMessageAt: now,
          },
          update: { subject: target.subject, status: "Active", lastMessageAt: now },
          select: { id: true },
        })
      : // Reply: reopen and re-stamp, but the SUBJECT is the thread's own.
        await tx.operationsConversation.update({
          where: { orgId_id: { orgId: actor.orgId, id: target.conversationId } },
          data: { status: "Active", lastMessageAt: now },
          select: { id: true },
        });

  const user = await tx.user.findUnique({
    where: { id: actor.userId },
    select: { name: true },
  });
  const message = await tx.operationsMessage.create({
    data: {
      orgId: actor.orgId,
      conversationId: conversation.id,
      authorUserId: actor.userId,
      authorDriverId: isDriver ? actor.driverId : null,
      authorRole: actor.role,
      authorName: user?.name?.trim() || (isDriver ? target.driverName : actor.email),
      body: input.body,
      clientMutationId: input.requestId,
      createdAt: now,
    },
    select: { id: true },
  });

  await logAction(
    actor,
    {
      action: "operations.message.send",
      entityType: "OperationsConversation",
      entityId: conversation.id,
      changes: {
        after: {
          messageId: message.id,
          loadId: target.mode === "derived" ? target.loadId : null,
          driverId: target.driverId,
        },
      },
      route: metadata.route ?? "POST /api/mobile/v1/operations/inbox",
      ip: metadata.ip,
      userAgent: metadata.userAgent,
    },
    tx
  );

  return {
    ok: true,
    conversationId: conversation.id,
    messageId: message.id,
    targetDriverId: target.driverId,
    replayed: false,
  };
}
