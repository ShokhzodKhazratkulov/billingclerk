/**
 * ROW SHAPES + READS for the inbox spine — the explicit column sets the executor
 * and the reconciler are allowed to see, and the four queries that fetch them.
 *
 * SPLIT FROM ./command-store.ts at the 600-LOC ceiling, on a real seam rather
 * than a pin (`docs/ENGINEERING_STANDARDS.md`: a file at the limit gets SPLIT,
 * never allowlisted). This module only READS; ./command-store.ts only WRITES.
 * Every write there carries a guard — a CAS predicate plus an affected-row
 * count — and keeping the guarded statements together is what makes the rule
 * "branch on the count" auditable at a glance instead of scattered among reads.
 *
 * EXPLICIT SELECTS, NEVER `include`. A column added later must not silently
 * widen what the decision path reads, nor what a stored receipt can carry.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import type { InboxCommandStatus } from "./contract";

/** The decision-relevant columns of `InboxItem`. */
export interface InboxItemRow {
  id: string;
  orgId: string;
  threadId: string;
  graphKey: string;
  graphVersion: string;
  sourceType: string;
  sourceId: string;
  sourceAgent: string;
  kind: string;
  reasonCode: string;
  entityType: string;
  entityId: string;
  customerId: string | null;
  loadId: string | null;
  financialsId: string | null;
  evidenceId: string | null;
  proposedActionKey: string | null;
  proposedArgs: Prisma.JsonValue | null;
  exposureCents: number | null;
  exposureBand: number;
  exposureBasis: string;
  state: string;
  executionState: string;
  blockedReason: string | null;
  suppressedUntil: Date | null;
  suppressReason: string | null;
  sendLeaseExpiresAt: Date | null;
  firstSeenAt: Date;
  sourceFingerprint: string;
  version: number;
}

export const INBOX_ITEM_SELECT = {
  id: true,
  orgId: true,
  threadId: true,
  graphKey: true,
  graphVersion: true,
  sourceType: true,
  sourceId: true,
  sourceAgent: true,
  kind: true,
  reasonCode: true,
  entityType: true,
  entityId: true,
  customerId: true,
  loadId: true,
  financialsId: true,
  evidenceId: true,
  proposedActionKey: true,
  proposedArgs: true,
  exposureCents: true,
  exposureBand: true,
  exposureBasis: true,
  state: true,
  executionState: true,
  blockedReason: true,
  suppressedUntil: true,
  suppressReason: true,
  sendLeaseExpiresAt: true,
  firstSeenAt: true,
  sourceFingerprint: true,
  version: true,
} as const;

export interface InboxCommandRow {
  id: string;
  orgId: string;
  itemId: string;
  requestId: string;
  payloadHash: string;
  actionKey: string;
  argsHash: string;
  effectLocality: string;
  /** The item state the claim moved OUT of. The reconciler's only honest way to
   *  restore an item after a crash left it `Processing`. */
  claimedFromState: string | null;
  status: string;
  resultCode: string | null;
  resultJson: string | null;
  effectRef: string | null;
  providerAttemptRef: string | null;
  dispatchedAt: Date | null;
  completedAt: Date | null;
  reconciledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export const INBOX_COMMAND_SELECT = {
  id: true,
  orgId: true,
  itemId: true,
  requestId: true,
  payloadHash: true,
  actionKey: true,
  argsHash: true,
  effectLocality: true,
  claimedFromState: true,
  status: true,
  resultCode: true,
  resultJson: true,
  effectRef: true,
  providerAttemptRef: true,
  dispatchedAt: true,
  completedAt: true,
  reconciledAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export async function loadInboxItem(
  tx: Prisma.TransactionClient,
  orgId: string,
  itemId: string
): Promise<InboxItemRow | null> {
  return tx.inboxItem.findFirst({ where: { orgId, id: itemId }, select: INBOX_ITEM_SELECT });
}

// ---------------------------------------------------------------------------
// R8 — the closure verifier's read shape
// ---------------------------------------------------------------------------

/**
 * The closure verifier (`./closure-verifier.ts`) reads items OUTSIDE any claim
 * — it is the other sanctioned writer besides the executor (mirrors
 * `./pipeline-alarms.ts`'s own exception) — so it needs a few columns
 * `INBOX_ITEM_SELECT` deliberately omits (that shape is "what a live claim
 * decision needs"): `resolvedAt`/`outcomeCode` to know what a Resolved item's
 * outcome WAS, and `reopenedCount`/`observedContradictionAt` to write the
 * reopen. Everything `INBOX_ITEM_SELECT` already carries stays, because a
 * closure observer may need the same domain join keys (`loadId`,
 * `financialsId`, …) an action handler's `exposure()`/`preconditions()` would.
 */
export interface InboxClosureItemRow extends InboxItemRow {
  resolvedAt: Date | null;
  outcomeCode: string | null;
  reopenedCount: number;
  observedContradictionAt: Date | null;
  updatedAt: Date;
}

export const INBOX_CLOSURE_ITEM_SELECT = {
  ...INBOX_ITEM_SELECT,
  resolvedAt: true,
  outcomeCode: true,
  reopenedCount: true,
  observedContradictionAt: true,
  updatedAt: true,
} as const;

/** Every OPEN item, oldest-touched first, bounded — a sweep, never a scan
 *  (`./reconcile.ts`'s own phrase for the identical shape). */
export async function findOpenInboxItemsForClosure(
  tx: Prisma.TransactionClient,
  orgId: string,
  take: number
): Promise<InboxClosureItemRow[]> {
  return tx.inboxItem.findMany({
    where: { orgId, state: "Open" },
    orderBy: { updatedAt: "asc" },
    take,
    select: INBOX_CLOSURE_ITEM_SELECT,
  });
}

/** Every item RESOLVED within `resolvedSince..now`, oldest-touched first,
 *  bounded. `resolvedAt` is nullable on the column, but every row that reaches
 *  `state: "Resolved"` through either the executor or the pipeline-alarm
 *  exception stamps it in the same statement — a `gte` filter here is a
 *  deliberate exclusion of rows outside the window, not the C-1 `{not:}`
 *  NULL-dropping hazard (there is no NULL to drop: a Resolved row with a NULL
 *  `resolvedAt` would already be a bug elsewhere, and this filter simply does
 *  not surface it, which is correct — it is outside the 30-day claim either way). */
export async function findRecentlyResolvedInboxItemsForClosure(
  tx: Prisma.TransactionClient,
  orgId: string,
  resolvedSince: Date,
  take: number
): Promise<InboxClosureItemRow[]> {
  return tx.inboxItem.findMany({
    where: { orgId, state: "Resolved", resolvedAt: { gte: resolvedSince } },
    orderBy: { updatedAt: "asc" },
    take,
    select: INBOX_CLOSURE_ITEM_SELECT,
  });
}

export async function findInboxCommandById(
  tx: Prisma.TransactionClient,
  orgId: string,
  commandId: string
): Promise<InboxCommandRow | null> {
  return tx.inboxCommand.findFirst({
    where: { orgId, id: commandId },
    select: INBOX_COMMAND_SELECT,
  });
}

export async function findInboxCommandByRequestId(
  tx: Prisma.TransactionClient,
  orgId: string,
  requestId: string
): Promise<InboxCommandRow | null> {
  return tx.inboxCommand.findFirst({ where: { orgId, requestId }, select: INBOX_COMMAND_SELECT });
}

/** Oldest-first bounded page of commands in one status, stuck longer than
 *  `olderThan`. A sweep, never a scan. */
export async function findInboxCommandsInStatusSince(
  tx: Prisma.TransactionClient,
  orgId: string,
  status: InboxCommandStatus,
  olderThan: Date,
  take: number
): Promise<InboxCommandRow[]> {
  return tx.inboxCommand.findMany({
    where: { orgId, status, updatedAt: { lt: olderThan } },
    orderBy: { updatedAt: "asc" },
    take,
    select: INBOX_COMMAND_SELECT,
  });
}
