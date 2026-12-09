/**
 * WEB OPERATIONS INBOX — the wire contract for driver↔dispatch messages.
 *
 * ZERO SERVER IMPORTS (C-8). This module may import only `zod`,
 * `@/lib/role-types` (a pure type module) and `@/lib/mobile/operations-contract`
 * (itself zod-only — verified: its whole import list is `import { z } from
 * "zod"`). Nothing here may reach `db`/`with-org`/`pg`/`qbo`, because a
 * `"use client"` component in a later slice imports these types and this schema;
 * one server import would drag the whole server graph into the browser bundle
 * and break `next build` with "Can't resolve 'dns'/'fs'" while tsc and vitest
 * stayed green (DEFECT_LOG C-8, instance D1).
 */
import { z } from "zod";
import { operationsMessageInputSchema } from "@/lib/mobile/operations-contract";
import type { Role } from "@/lib/role-types";

/**
 * WHO MAY SEE THE OPERATIONS INBOX — one list, read by every place that asks
 * (the route gate, `officeActorFromSession`'s defence-in-depth check, and the
 * sidebar/page slices that follow).
 *
 * These are exactly `OFFICE_ROLES` in `src/lib/mobile/operations-messaging.ts`,
 * the server that actually decides whether a message may be sent. `accountant`
 * is deliberately ABSENT even though it is in `INBOX_VIEW_ROLES` for the Gmail
 * inbox: `sendOperationsMessage` refuses an accountant with `forbidden`, so
 * drawing the surface for that role would be a link into a 403 — the same
 * display-only-guard mismatch C-2 exists to prevent, in its mirror-image form.
 *
 * `owner` IS LISTED even though `requireRole` short-circuits owner before it
 * consults the array (`src/lib/require-role.ts`). This constant is not only a
 * `requireRole` argument — `canAccessRoute` does a plain `includes`, so an
 * omitted `owner` would HIDE the surface from the org's owner, and
 * `officeActorFromSession` below does a plain membership test too. The list is
 * therefore the complete answer to "who may act here", and the redundancy on
 * the `requireRole` side is the harmless half.
 */
export const OPERATIONS_INBOX_VIEW_ROLES = [
  "owner",
  "admin",
  "dispatcher",
] as const satisfies readonly Role[];

/** A mutable copy for `requireRole`, whose parameter is `Role[]`. */
export function operationsInboxViewRoles(): Role[] {
  return [...OPERATIONS_INBOX_VIEW_ROLES];
}

/** Conversation lifecycle as the web reader reports it. The database column is
 *  a free-form String, so the boundary narrows it rather than asserting. */
export const OPERATIONS_INBOX_CONVERSATION_STATUSES = [
  "Active",
  "Archived",
] as const;

export type OperationsInboxConversationStatus =
  (typeof OPERATIONS_INBOX_CONVERSATION_STATUSES)[number];

/**
 * Narrow a stored `OperationsConversation.status` to the wire union.
 *
 * Pure, total, and deliberately NOT a throw: the column is an unconstrained
 * String (see the model in prisma/schema.prisma), and a row whose status drifted
 * must still be readable. Only the exact literal `"Archived"` archives; anything
 * else — including a future value nobody taught this reader — reads as Active,
 * which is the value the writer defaults to.
 */
export function operationsInboxConversationStatus(
  value: string
): OperationsInboxConversationStatus {
  return value === "Archived" ? "Archived" : "Active";
}

export interface OperationsInboxMessage {
  id: string;
  authorUserId: string;
  authorDriverId: string | null;
  authorRole: string;
  authorName: string;
  body: string;
  /** ISO-8601. Serialized at the lib boundary so the route is a pure passthrough. */
  createdAt: string;
  /** Authored by the requesting office user. Never used as an authorization fact. */
  mine: boolean;
}

export interface OperationsInboxConversationPreview {
  body: string;
  authorName: string;
  authorRole: string;
  authorDriverId: string | null;
  createdAt: string;
}

export interface OperationsInboxConversation {
  id: string;
  loadId: string | null;
  loadNumber: string | null;
  driverId: string;
  driverName: string;
  subject: string;
  status: OperationsInboxConversationStatus;
  lastMessageAt: string | null;
  lastMessage: OperationsInboxConversationPreview | null;
  messageCount: number;
  unreadCount: number;
}

export interface OperationsInboxListEnvelope {
  conversations: OperationsInboxConversation[];
  /**
   * Unread across EVERY Active conversation in the org, not only the drawn
   * page. It may therefore exceed the sum of `conversations[].unreadCount`, and
   * `hasMore` is what explains the difference — the alternative, a page-bounded
   * total, is a badge reading 0 beside a thread showing 1 (C-73).
   */
  unreadTotal: number;
  /** More Active conversations exist than this page returned. */
  hasMore: boolean;
  generatedAt: string;
}

export interface OperationsInboxThreadEnvelope {
  conversation: OperationsInboxConversation;
  messages: OperationsInboxMessage[];
}

export interface OperationsInboxUnreadEnvelope {
  unreadTotal: number;
}

export interface OperationsInboxSendResult {
  ok: true;
  conversationId: string;
  messageId: string;
  replayed: boolean;
}

/**
 * The office send command.
 *
 * `requestId` is the SAME schema object the native outbox already validates
 * against — reached through `operationsMessageInputSchema.shape.requestId`
 * rather than restated, because two hand-maintained copies of one rule is
 * exactly how a predicate drifts (C-73). `body`'s bounds are restated because
 * they belong to this command too and zod gives no way to share a single field
 * without sharing the whole object; `operations-inbox-contract.test.ts` pins
 * both against the mobile schema so a change on either side fails the suite.
 *
 * The un-refined object is exported as `operationsInboxSendBaseSchema` for one
 * reason: it is what makes `shape.requestId === operationsMessageInputSchema
 * .shape.requestId` assertable by identity in `contract.test.ts`. A test that
 * only re-lists the accepted request-id strings would agree with itself while
 * the native rule drifted.
 *
 * ADDRESSING — exactly one mode, enforced here rather than resolved silently:
 *  • `conversationId` — reply into an existing thread. Its driver and load are
 *    read back from the row, so `driverId`/`loadId` in the same body would be
 *    input the server accepts and then ignores. `.strict()` already says this
 *    schema refuses what it does not act on; the refinement extends that to a
 *    key that is present but inert.
 *  • no `conversationId` — `driverId` and/or `loadId`, exactly the combinations
 *    `sendOperationsMessage` already adjudicates (it derives the driver from an
 *    assigned load and answers `assignment_conflict` when the two disagree).
 *    That adjudication is NOT restated here; this schema only guarantees a
 *    target exists.
 */
export const operationsInboxSendBaseSchema = z
  .object({
    requestId: operationsMessageInputSchema.shape.requestId,
    body: z.string().trim().min(1).max(2_000),
    conversationId: z.string().trim().min(1).max(100).optional(),
    driverId: z.string().trim().min(1).max(100).optional(),
    loadId: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

/** @see operationsInboxSendBaseSchema — the refinement below is what callers use. */
export const operationsInboxSendSchema = operationsInboxSendBaseSchema
  .superRefine((value, ctx) => {
    if (value.conversationId) {
      if (value.driverId !== undefined || value.loadId !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["conversationId"],
          message:
            "Send to a conversation OR to a driver/load, not both — the conversation already names its driver and load.",
        });
      }
      return;
    }
    if (value.driverId === undefined && value.loadId === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["driverId"],
        message: "Choose a conversation, a driver, or a load to send to.",
      });
    }
  });

export type OperationsInboxSendInput = z.infer<typeof operationsInboxSendSchema>;
