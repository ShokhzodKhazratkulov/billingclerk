/**
 * Web operations inbox (driver↔dispatch messages for the office): the two
 * mutation routes under `/api/operations/inbox`. Kept in a focused file so the
 * manifest holds its LOC ceiling while the exhaustive census still rejects any
 * unclassified mutation route.
 */
export const OPERATIONS_INBOX_NON_DIRECT_AUDIT_CLASSIFICATIONS = [
  {
    routeFile: "src/app/api/operations/inbox/route.ts",
    kind: "audited-helper",
    // TWO hops, on purpose. The route calls sendOperationsInboxMessage, which
    // resolves the conversation's driver/load and then calls the EXISTING
    // sendOperationsMessage — the same writer the native route uses, and the
    // one that emits the `operations.message.send` logAction receipt inside the
    // caller's withOrg transaction. The web transport changes only the audited
    // `route` value ("POST /api/operations/inbox"), never the receipt itself.
    bridge: "sendOperationsInboxMessage",
    auditOwnerFile: "src/lib/mobile/operations-messaging.ts",
  },
  {
    routeFile: "src/app/api/operations/inbox/[conversationId]/read/route.ts",
    kind: "per-viewer-receipt",
    reason:
      "Moving one office user's own read cursor on a conversation commits no tenant operational state and is invisible to every other member — several dispatchers watch the same thread and each carries an independent cursor. It is per-viewer UI state, so an AuditLog row every time a thread is opened would bury the operator actions this manifest exists to keep findable. The message SEND on the sibling route is audited; the receipt is not.",
  },
] as const;
