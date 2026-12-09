/**
 * THE STATEMENTS the inbox executor and reconciler write through — one function
 * per state-changing statement, each carrying its own guard (CAS predicate,
 * affected-row count, transition legality).
 *
 * Split from ./executor.ts so ORDER and STATEMENTS are separately readable and
 * separately testable, exactly as `src/lib/needs-attention/command-store.ts`
 * splits them for the legacy path. The three rules that file established hold
 * verbatim here:
 *
 *  1. **Never a raw status write.** Every `InboxCommand.status` change goes
 *     through ./command-state.ts's closed diagram FIRST, then through an
 *     `updateMany` whose `where` pins the expected current status. An illegal
 *     transition is a typed refusal; a lost race is an affected-row count of
 *     zero, never a silent overwrite.
 *  2. **Branch on the affected-row count.** Every conditional update returns its
 *     count. The measured "one click, two effects" bug (`needs-attention/
 *     execute-command.ts:281-289`) was a discarded count.
 *  3. **Tenant-scoped, always.** `orgId` is in every predicate. RLS is the floor
 *     under `InboxItem`/`InboxCommand`, but `UserOrganization` is BOOTSTRAP-
 *     EXEMPT from RLS (`src/lib/rls-coverage.test.ts`), so for
 *     `lockInboxMembership` the explicit `"orgId" = $1` IS the tenant boundary.
 *
 * READS LIVE NEXT DOOR, in ./command-rows.ts (split at the 600-LOC ceiling on a
 * real seam): this file is WRITES ONLY, so "every conditional update returns its
 * count" is checkable by reading one file top to bottom.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { captureError } from "@/lib/observe";
import { transitionInboxCommandStatus } from "./command-state";
import { findInboxCommandByRequestId, INBOX_COMMAND_SELECT, type InboxCommandRow } from "./command-rows";
import type { InboxCommandStatus, InboxEffectLocality } from "./contract";

// ---------------------------------------------------------------------------
// The membership linearization point
// ---------------------------------------------------------------------------

export type InboxMembershipLock =
  | { readonly found: false }
  | { readonly found: true; readonly role: string; readonly status: string };

/**
 * `SELECT ... FOR UPDATE` on the deciding actor's `UserOrganization` row, taken
 * inside the effect transaction immediately before the role check — the
 * linearization rule ported verbatim from `needs-attention/command-store.ts`,
 * including WHY it is a row lock and not a version CAS: every membership
 * mutation in this repo is a plain `UPDATE "UserOrganization" SET role/status`,
 * which already takes an exclusive row lock, so the two paths contend on the
 * same row with nothing the membership writer must opt into.
 *
 * The resulting guarantee, precisely: there is no interleaving in which an
 * effect is authorized by a role that had already been revoked at the moment the
 * decision linearized. Under READ COMMITTED (which `with-org.ts` deliberately
 * keeps) a revocation that commits first makes this transaction block, then
 * re-read the COMMITTED row and deny.
 *
 * `status` comes back beside `role` because a SUSPENDED member keeps their row;
 * comparing only `role` would authorize a suspended admin.
 */
export async function lockInboxMembership(
  tx: Prisma.TransactionClient,
  orgId: string,
  userId: string
): Promise<InboxMembershipLock> {
  const rows = await tx.$queryRaw<Array<{ role: string; status: string }>>`
    SELECT "role", "status"
    FROM "UserOrganization"
    WHERE "orgId" = ${orgId} AND "userId" = ${userId}
    FOR UPDATE
  `;
  const row = rows[0];
  if (!row) return { found: false };
  return { found: true, role: row.role, status: row.status };
}

// ---------------------------------------------------------------------------
// Command creation (idempotency) — savepoint-wrapped
// ---------------------------------------------------------------------------

/** Monotonic per-process savepoint suffix, built from a private counter and
 *  never from caller input, so nothing injectable reaches `$executeRawUnsafe`. */
let savepointSeq = 0;

export interface CreateInboxCommandInput {
  orgId: string;
  itemId: string;
  requestId: string;
  payloadHash: string;
  actionKey: string;
  argsHash: string;
  /** On this spine the ACTION KEY is the decision — the column is retained from
   *  `AttentionCommand` so the archive's readers keep working (contract D9). */
  decision: string;
  expectedVersion: number;
  expectedFingerprint: string;
  threadId: string;
  graphVersion: string;
  /** Recorded on the ROW, never inferred from the catalog at read time. */
  effectLocality: InboxEffectLocality;
  /** The item state this claim is moving OUT of, recorded BEFORE the CAS writes
   *  `Processing` over it — after that the original is unrecoverable, which is
   *  precisely the situation the reconciler finds itself in. */
  claimedFromState: string;
  actorUserId: string;
  actorEmail: string | null;
  actorRole: string | null;
  /** NOT NULL on purpose (C-19): which CREDENTIAL decided, not merely which
   *  human. A path that forgets it violates a constraint. */
  actorChannel: string;
  actorClientId: string | null;
  actorGrantId: string | null;
}

export type CreateInboxCommandOutcome =
  | { readonly created: true; readonly row: InboxCommandRow }
  | { readonly created: false; readonly row: InboxCommandRow };

/**
 * Create the command row, or return the one that already holds this
 * `(orgId, requestId)` — the create-or-replay that lands on
 * `@@unique([orgId, requestId])`. A P2002 here means *this exact request already
 * happened*: a REPLAY, never a second effect.
 *
 * SAVEPOINT-WRAPPED, for a measured reason: a unique violation aborts the whole
 * PostgreSQL transaction (25P02), so without a savepoint the losing side of an
 * idempotency race could not go on to READ the winning row — every later
 * statement would fail and the eventual COMMIT would silently ROLLBACK.
 *
 * On the LOCAL lane this insert is also the concurrency primitive that makes a
 * simultaneous duplicate safe: the second transaction's insert BLOCKS on the
 * unique index until the first commits, then raises P2002 and replays the
 * committed receipt. The advisory lock upstream serializes different keys on the
 * same item; this index serializes the same key.
 *
 * Any non-unique error propagates untouched — a genuine database fault must
 * never be laundered into "already exists".
 */
export async function createInboxCommand(
  tx: Prisma.TransactionClient,
  input: CreateInboxCommandInput
): Promise<CreateInboxCommandOutcome> {
  const canSavepoint = typeof tx.$executeRawUnsafe === "function";
  const savepoint = `inbox_cmd_${(savepointSeq = (savepointSeq + 1) % 1_000_000)}`;
  if (canSavepoint) await tx.$executeRawUnsafe(`SAVEPOINT ${savepoint}`);

  try {
    const row = await tx.inboxCommand.create({
      data: {
        orgId: input.orgId,
        itemId: input.itemId,
        requestId: input.requestId,
        payloadHash: input.payloadHash,
        actionKey: input.actionKey,
        argsHash: input.argsHash,
        decision: input.decision,
        expectedVersion: input.expectedVersion,
        expectedFingerprint: input.expectedFingerprint,
        threadId: input.threadId,
        graphVersion: input.graphVersion,
        effectLocality: input.effectLocality,
        claimedFromState: input.claimedFromState,
        status: "Processing",
        actorUserId: input.actorUserId,
        actorEmail: input.actorEmail,
        actorRole: input.actorRole,
        actorChannel: input.actorChannel,
        actorClientId: input.actorClientId,
        actorGrantId: input.actorGrantId,
      },
      select: INBOX_COMMAND_SELECT,
    });
    if (canSavepoint) await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);
    return { created: true, row };
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    if (canSavepoint) await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${savepoint}`);
    const existing = await findInboxCommandByRequestId(tx, input.orgId, input.requestId);
    if (!existing) {
      // The constraint said a row exists; the read says it does not. Not a state
      // this code can reason about, so it fails loudly rather than pretending.
      captureError(e, {
        scope: "inbox.createInboxCommand.phantom",
        extra: { orgId: input.orgId, requestId: input.requestId },
      });
      throw e;
    }
    return { created: false, row: existing };
  }
}

// ---------------------------------------------------------------------------
// Conditional writes
// ---------------------------------------------------------------------------

/**
 * THE ITEM CAS, as ONE statement: the item is claimed only if it is still in a
 * state this action may run from AND still at the exact `version` and
 * `sourceFingerprint` the operator was looking at. Returns the affected-row
 * count; the caller branches on exactly one.
 *
 * `version` is deliberately NOT incremented (contract §1.3: it "increments ONLY
 * when sourceFingerprint changes"). A decision that bumped it would 409 every
 * other open decision on the owner's screen.
 *
 * `sendLeaseExpiresAt` is written only by the REMOTE lane, which passes a
 * non-null lease; the local lane leaves the column alone.
 */
export async function claimInboxItem(
  tx: Prisma.TransactionClient,
  args: {
    orgId: string;
    itemId: string;
    expectedVersion: number;
    expectedFingerprint: string;
    fromStates: readonly string[];
    executionState: string;
    sendLeaseExpiresAt?: Date;
  }
): Promise<number> {
  const result = await tx.inboxItem.updateMany({
    where: {
      orgId: args.orgId,
      id: args.itemId,
      version: args.expectedVersion,
      sourceFingerprint: args.expectedFingerprint,
      state: { in: [...args.fromStates] },
    },
    data: {
      state: "Processing",
      executionState: args.executionState,
      ...(args.sendLeaseExpiresAt === undefined
        ? {}
        : { sendLeaseExpiresAt: args.sendLeaseExpiresAt }),
    },
  });
  return result.count;
}

export interface SettleInboxItemArgs {
  orgId: string;
  itemId: string;
  state: string;
  executionState: string;
  outcomeCode: string | null;
  outcomeRef: string | null;
  observedAt: Date | null;
  observedState: Prisma.InputJsonValue | null;
  outcomeVerifiedAt: Date | null;
  resolvedAt: Date | null;
  blockedReason: string | null;
  suppressedUntil?: Date | null;
  suppressReason?: string | null;
  driftReason?: string | null;
  /** Which states this settle may move OUT of. Defaults to the claim's
   *  `Processing`. */
  fromStates?: readonly string[];
  /** A SECOND CAS term. `state` alone is not always enough: a `Blocked` item is
   *  decidable, so between one command going `Unknown` and its reconciliation a
   *  NEW command can claim the same item and leave it `Processing`. Pinning the
   *  `executionState` the earlier command left makes that lose the CAS instead
   *  of clobbering the live decision. */
  expectExecutionState?: string;
  /** Clear the remote lane's send lease. */
  clearSendLease?: boolean;
}

/**
 * The item write. **THE EXECUTOR IS THE ONLY WRITER OF `state`** (contract §6),
 * and this is the only statement that writes it after a claim.
 */
export async function settleInboxItem(
  tx: Prisma.TransactionClient,
  args: SettleInboxItemArgs
): Promise<number> {
  const result = await tx.inboxItem.updateMany({
    where: {
      orgId: args.orgId,
      id: args.itemId,
      state: { in: [...(args.fromStates ?? ["Processing"])] },
      ...(args.expectExecutionState === undefined
        ? {}
        : { executionState: args.expectExecutionState }),
    },
    data: {
      state: args.state,
      executionState: args.executionState,
      outcomeCode: args.outcomeCode,
      outcomeRef: args.outcomeRef,
      observedAt: args.observedAt,
      ...(args.observedState === null ? {} : { observedState: args.observedState }),
      outcomeVerifiedAt: args.outcomeVerifiedAt,
      resolvedAt: args.resolvedAt,
      blockedReason: args.blockedReason,
      ...(args.suppressedUntil === undefined ? {} : { suppressedUntil: args.suppressedUntil }),
      ...(args.suppressReason === undefined ? {} : { suppressReason: args.suppressReason }),
      ...(args.driftReason === undefined ? {} : { driftReason: args.driftReason }),
      ...(args.clearSendLease ? { sendLeaseExpiresAt: null } : {}),
    },
  });
  return result.count;
}

export type InboxCommandTransitionOutcome =
  | { readonly ok: true; readonly status: InboxCommandStatus }
  | { readonly ok: false; readonly reason: "illegal_transition" | "lost_cas" };

/**
 * The ONLY way a command's status changes.
 *
 * Two guards in order: the closed diagram (./command-state.ts) decides whether
 * the arrow exists, then the `updateMany` pins `status: from` so a concurrent
 * writer that already moved the row LOSES (count 0 → `lost_cas`) instead of
 * being silently clobbered.
 *
 * `expectDispatchedAtNull` is a third, optional guard for exactly one caller:
 * the reconciler's `never_dispatched` transition, whose entire justification is
 * "`dispatchedAt` was null when I read this row". Without it the CAS proves only
 * "the status was still Processing", which stays true across the decider's
 * dispatch stamp — and the sweep would write a terminal `never_dispatched` over
 * a command that HAD dispatched.
 */
export async function transitionInboxCommand(
  tx: Prisma.TransactionClient,
  args: {
    orgId: string;
    commandId: string;
    from: string;
    to: InboxCommandStatus;
    resultCode: string;
    resultJson: string | null;
    effectRef?: string | null;
    providerAttemptRef?: string | null;
    completedAt?: Date | null;
    reconciledAt?: Date | null;
    expectDispatchedAtNull?: boolean;
  }
): Promise<InboxCommandTransitionOutcome> {
  const legality = transitionInboxCommandStatus(args.from, args.to);
  if (!legality.ok) return { ok: false, reason: "illegal_transition" };

  const result = await tx.inboxCommand.updateMany({
    where: {
      orgId: args.orgId,
      id: args.commandId,
      status: args.from,
      ...(args.expectDispatchedAtNull ? { dispatchedAt: null } : {}),
    },
    data: {
      status: args.to,
      resultCode: args.resultCode,
      resultJson: args.resultJson,
      ...(args.effectRef === undefined ? {} : { effectRef: args.effectRef }),
      ...(args.providerAttemptRef === undefined
        ? {}
        : { providerAttemptRef: args.providerAttemptRef }),
      ...(args.completedAt === undefined ? {} : { completedAt: args.completedAt }),
      ...(args.reconciledAt === undefined ? {} : { reconciledAt: args.reconciledAt }),
    },
  });
  if (result.count !== 1) return { ok: false, reason: "lost_cas" };
  return { ok: true, status: args.to };
}

/**
 * Persist the EFFECT RECORD on a still-`Processing` local command: the summary
 * `execute()` returned plus its `effectRef`, written in the SAME transaction as
 * the effect itself.
 *
 * WHY IT EXISTS. `observe()` runs later and — after a process death — in a later
 * PROCESS, driven by ./reconcile.ts. Without this row the reconciler would know
 * that an effect committed but not WHAT it committed, so it could only guess or
 * give up; with it, the recovery path calls the handler's own `observe()` with
 * byte-identical inputs to the live path. It is deliberately NOT a status
 * change: the command stays `Processing` until the observation settles it.
 */
export async function recordInboxEffect(
  tx: Prisma.TransactionClient,
  args: { orgId: string; commandId: string; resultJson: string; effectRef: string | null }
): Promise<number> {
  const result = await tx.inboxCommand.updateMany({
    where: { orgId: args.orgId, id: args.commandId, status: "Processing" },
    data: { resultJson: args.resultJson, effectRef: args.effectRef },
  });
  return result.count;
}

/**
 * Stamp `dispatchedAt` WITHOUT changing status — the REMOTE lane's durable
 * marker that the effect path was entered, and the single fact that lets the
 * reconciler tell "died before the send" (safe to terminate as never-dispatched,
 * item released) from "died after the send" (`Unknown`, never retried).
 *
 * ITS OWN ONE-STATEMENT TRANSACTION, committed after the claim and immediately
 * before the irreversible call. Stamped inside the claim it would be true for
 * every claimed command and could prove nothing; stamped after the call it would
 * be false for exactly the crashes it exists to describe.
 *
 * THE `status: "Processing"` PREDICATE IS LOAD-BEARING. Between the claim's
 * commit and this statement a reconciler sweep may legally terminalize the row
 * (`Processing` + `dispatchedAt` null = provably never dispatched) and RELEASE
 * the item. An affected-row count of 0 means exactly that happened, and THE
 * CALLER MUST NOT DISPATCH — measured on the pre-fix legacy code, which
 * discarded this count: the effect ran anyway, the caller was told
 * `never_dispatched`, and the released item was decidable again. One click, two
 * effects.
 */
export async function markInboxCommandDispatched(
  tx: Prisma.TransactionClient,
  orgId: string,
  commandId: string,
  dispatchedAt: Date
): Promise<number> {
  const result = await tx.inboxCommand.updateMany({
    where: { orgId, id: commandId, status: "Processing" },
    data: { dispatchedAt },
  });
  return result.count;
}

/**
 * Renew the remote lane's send lease immediately before the irreversible call.
 *
 * THE MATCH IS EXACT EQUALITY, NEVER `gte` (contract §5.2, and
 * `ar-agent/send-dispatch.ts:162`'s measured reason): a `gte` predicate lets two
 * senders both believe they hold the lease, because a second sender's later
 * expiry also satisfies `>= now`. Only the holder of the EXACT instant it wrote
 * may renew it, and a count of 0 means it is not this process's row any more.
 */
export async function renewInboxSendLease(
  tx: Prisma.TransactionClient,
  args: {
    orgId: string;
    itemId: string;
    expectedLease: Date;
    nextLease: Date;
  }
): Promise<number> {
  const result = await tx.inboxItem.updateMany({
    where: {
      orgId: args.orgId,
      id: args.itemId,
      state: "Processing",
      sendLeaseExpiresAt: args.expectedLease,
    },
    data: { sendLeaseExpiresAt: args.nextLease },
  });
  return result.count;
}
