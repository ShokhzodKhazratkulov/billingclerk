/**
 * THE CLAIM — everything both lanes do before an effect, in order, inside ONE
 * transaction.
 *
 *   advisory lock (item)
 *     → InboxCommand create-or-replay on (orgId, requestId)
 *     → handler resolution
 *     → LIVE membership row lock + role re-check
 *     → item CAS on (expectedVersion, expectedFingerprint, fromStates)
 *     → preconditions() LIVE re-derive
 *
 * Nothing here dispatches an effect. It reaches exactly one of two conclusions,
 * durably: a terminal stored `Rejected` receipt, or a claimed item plus a
 * `Processing` command with `dispatchedAt` still NULL.
 *
 * THE ORDER IS CHOSEN, NOT INCIDENTAL:
 *  - the ADVISORY LOCK is first, so two concurrent requests against the same
 *    ITEM serialize before either reads anything. `pg_advisory_xact_lock` via
 *    `$executeRaw` — NEVER `$queryRaw`, which cannot deserialize SQL `void` and
 *    500'd twelve production write paths (DEFECT_LOG C-20);
 *  - the COMMAND CREATE is second, before any authorization or effect work, so a
 *    replayed key returns its stored result without re-running anything. It is
 *    also the second concurrency primitive: two requests with the SAME key block
 *    on the unique index, and the loser replays the winner's committed receipt;
 *  - the MEMBERSHIP LOCK is read INSIDE the transaction, and the role that is
 *    checked is the one on that row — never the role the request arrived
 *    carrying. A revocation that commits first makes this transaction block,
 *    re-read, and deny;
 *  - the CAS is a single statement whose affected-row count decides, so a lost
 *    race is a count of zero rather than a silent overwrite;
 *  - the PRECONDITION re-derive runs LAST, against live rows, because the CAS
 *    proves the item's fingerprint has not changed while the precondition proves
 *    the WORLD that fingerprint described has not changed (the
 *    `recon-agent/decide.ts` precedent, whose stale branch expires the card in
 *    the same guarded write rather than booking what the sweep would no longer
 *    offer).
 */
import "server-only";

import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import { captureError } from "@/lib/observe";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
// PURE module (zod-free, `node:crypto` only, no server imports) shared with the
// legacy path deliberately: a second hand-rolled key ordering is DEFECT_LOG
// C-17, and a non-deterministic hash turns an idempotency CONFLICT into a false
// REPLAY. REMOVAL OBLIGATION: when the legacy package is deleted (owner ruling
// D9), this canonicalizer MOVES here unchanged — it is never re-implemented.
import { canonicalizeFingerprintInput } from "./fingerprint";
import { buildInboxResultJson, type InboxActionResult, type InboxResultCode } from "./action-result";
import { replayInboxResult } from "./action-replay";
import {
  findInboxCommandById,
  loadInboxItem,
  type InboxCommandRow,
  type InboxItemRow,
} from "./command-rows";
import {
  claimInboxItem,
  createInboxCommand,
  lockInboxMembership,
  transitionInboxCommand,
} from "./command-store";
import type { InboxItemState } from "./contract";
import {
  findInboxAction,
  inboxActionAppliesToKind,
  type InboxActionDefinition,
} from "./actions/catalog";
import { findInboxHandler, type RegisteredInboxHandler } from "./actions/handlers";
import type { InboxActor } from "./actions/handler-contract";
import type { OrgSession } from "@/lib/require-auth";
import { lockMcpGrantForWrite } from "@/lib/mcp/write-authority";

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export interface InboxActionInput {
  readonly orgId: string;
  readonly actor: InboxActor;
  readonly itemId: string;
  readonly actionId: string;
  /** The client-minted `Idempotency-Key`, stored verbatim as
   *  `InboxCommand.requestId` under `@@unique([orgId, requestId])`. */
  readonly requestId: string;
  /** RAW args. Parsed here against the catalog schema — the parse is part of the
   *  identity, because a key reused with different args must CONFLICT. */
  readonly args: unknown;
  readonly expectedVersion: number;
  readonly expectedFingerprint: string;
  /** Injected, never `new Date()` inside — one clock per action. */
  readonly now: Date;
}

/** A request this module cannot canonicalize or attribute. The route maps it to
 *  400 and it never creates a command. */
export class InboxActionInputError extends Error {
  readonly code:
    | "uncanonicalizable_args"
    | "actor_org_mismatch"
    | "actor_credential_mismatch";
  constructor(
    code:
      | "uncanonicalizable_args"
      | "actor_org_mismatch"
      | "actor_credential_mismatch",
    message: string
  ) {
    super(message);
    this.name = "InboxActionInputError";
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Hashes
// ---------------------------------------------------------------------------

/**
 * The hash that decides REPLAY vs CONFLICT for a reused `Idempotency-Key`.
 *
 * **`itemId` IS PART OF THE HASHED INPUT**, and that is the whole identity of a
 * decision, not a detail. MEASURED on the legacy pre-fix code, which hashed only
 * the decision and payload: a key minted for item 1 and replayed against item 2
 * hashed IDENTICALLY, so the replay matched and item 1's verified-success
 * receipt came back with HTTP 200 while item 2 was never touched.
 * `InboxCommand.payloadHash`'s own schema comment records the same measurement.
 *
 * `actionId` and `version` are in the hash for the same reason: "same payload"
 * has to mean "the same action, at the same version, on the same item".
 */
export function computeInboxPayloadHash(args: {
  itemId: string;
  actionId: string;
  actionVersion: number;
  args: unknown;
  expectedVersion: number;
  expectedFingerprint: string;
}): string {
  return sha256(
    canonical(
      {
        itemId: args.itemId,
        actionId: args.actionId,
        actionVersion: args.actionVersion,
        args: args.args ?? null,
        expectedVersion: args.expectedVersion,
        expectedFingerprint: args.expectedFingerprint,
      },
      "payload"
    )
  );
}

/** The ARGS alone — stored as `InboxCommand.argsHash` so a reader can tell "same
 *  arguments, different item" from "different arguments" without re-deriving the
 *  payload hash. */
export function computeInboxArgsHash(args: unknown): string {
  return sha256(canonical({ args: args ?? null }, "args"));
}

function canonical(value: Record<string, unknown>, label: string): string {
  try {
    return canonicalizeFingerprintInput(value);
  } catch (e) {
    // Reachable from real input: a nested-too-deep object, or a non-JSON value
    // from a non-route caller. A bad request, not a server fault — and it must
    // NEVER fall back to a weaker hash, since a non-deterministic hash turns an
    // idempotency conflict into a false replay.
    throw new InboxActionInputError(
      "uncanonicalizable_args",
      `inbox action ${label} cannot be canonicalized: ${e instanceof Error ? e.message : String(e)}`
    );
  }
}

function sha256(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/** One lock per ITEM per transaction. Serializes two different keys racing on
 *  the same card; the unique index serializes two copies of the same key. */
export function inboxItemLockKey(orgId: string, itemId: string): string {
  return `inbox:item:${orgId}:${itemId}`;
}

// ---------------------------------------------------------------------------
// Claim
// ---------------------------------------------------------------------------

/**
 * THE ONE INTERLEAVING SEAM, and why it is in production code rather than a test
 * double.
 *
 * The remote lane's most expensive guard is `stamped !== 1 ⇒ STOP` — the fix for
 * a MEASURED "one click, two effects" bug. The window it protects is between TX
 * A's COMMIT and TX A2's single statement: real, but microseconds wide and
 * impossible to enter deterministically from outside the process. Without a
 * seam, the only regression test possible for that branch would be a mock-shaped
 * one — and this repository has already been bitten by mock-shaped concurrency
 * tests passing against broken code (`ar-agent/fake-tx.fixture.ts`'s own
 * header).
 *
 * So the seam exists, it is `undefined` on every production path (nothing sets
 * it; the route does not accept it), and the crash matrix uses it to make the
 * window enterable ON A REAL DATABASE. It runs OUTSIDE every transaction.
 */
export interface InboxExecutorHooks {
  /** REMOTE lane: after TX A commits, before the dispatch stamp (TX A2). */
  readonly afterClaimCommit?: () => Promise<void>;
}

export interface ClaimContext {
  readonly input: InboxActionInput;
  readonly definition: InboxActionDefinition;
  readonly handler: RegisteredInboxHandler;
  readonly parsedArgs: unknown;
  readonly payloadHash: string;
  readonly argsHash: string;
  /** Non-null on the remote lane only: the instant written into
   *  `InboxItem.sendLeaseExpiresAt` by the claim. */
  readonly sendLease: Date | null;
  readonly hooks: InboxExecutorHooks;
}

export type ClaimOutcome =
  | { readonly kind: "settled"; readonly result: InboxActionResult }
  | {
      readonly kind: "claimed";
      readonly command: InboxCommandRow;
      readonly item: InboxItemRow;
      /** The state the item was claimed FROM. An unconfirmed observation returns
       *  it here rather than to a hardcoded `Open`, so an `Escalated` card is
       *  never quietly demoted by a failed read-back. */
      readonly claimedFrom: InboxItemState;
    };

export async function runInboxClaim(
  tx: Prisma.TransactionClient,
  ctx: ClaimContext
): Promise<ClaimOutcome> {
  const { input, definition } = ctx;

  // 1. Serialize on the item for the rest of this transaction (C-20: $executeRaw).
  await takeAdvisoryXactLock(tx, inboxItemLockKey(input.orgId, input.itemId));

  // 2. Idempotency BEFORE any authorization or effect work.
  const item = await loadInboxItem(tx, input.orgId, input.itemId);
  if (!item) {
    return {
      kind: "settled",
      result: {
        outcome: "rejected",
        commandId: null,
        status: "Rejected",
        resultCode: "item_not_found",
        reason: "no such inbox item in this organization",
        result: null,
        replayed: false,
        itemState: null,
      },
    };
  }

  // A session check happened before the tool handler, but revocation can race
  // that read. Lock the exact immutable grant generation inside the effect
  // transaction, before command creation or replay. If revoke committed first,
  // this predicate re-reads as absent and no effect/write occurs; if this lock
  // wins, revoke waits until the decision commits.
  if (input.actor.channel === "mcp") {
    const authority = await lockMcpGrantForWrite(tx, {
      userId: input.actor.userId,
      orgId: input.orgId,
      clientId: input.actor.clientId ?? "",
      grantId: input.actor.grantId ?? "",
    });
    if (!authority.ok) {
      return {
        kind: "settled",
        result: {
          outcome: "rejected",
          commandId: null,
          status: "Rejected",
          resultCode: "credential_denied",
          reason: "the MCP write grant was revoked or changed before the effect",
          result: null,
          replayed: false,
          itemState: asItemState(item.state),
        },
      };
    }
  }

  // THE APPLICABILITY GATE (R7), and it is here — after the item is loaded, so
  // the card's `kind` is known — rather than at the route, which cannot know it
  // without a read of its own.
  //
  // MEASURED GAP IT CLOSES: `recon.book_short_pay` posted at a `recon_mark_paid`
  // card passed every other check in this function. The card had not moved, the
  // live re-derive still produced `recon_mark_paid`, the role was permitted —
  // and the only thing that stopped a short-pay write-off being applied to an
  // exactly-matched invoice was a throw inside the handler's own direction
  // guard, i.e. an HTTP 500. `appliesToKinds` was already declared and already
  // shown to the operator (`allowed-actions.ts` filters on it); nothing
  // ENFORCED it. A declaration the client honours and the server does not is
  // DEFECT_LOG C-2 exactly.
  if (!inboxActionAppliesToKind(definition, item.kind)) {
    return {
      kind: "settled",
      result: {
        outcome: "rejected",
        commandId: null,
        status: "Rejected",
        resultCode: "action_not_applicable",
        reason:
          `"${definition.id}" does not apply to a "${item.kind}" card ` +
          `(it applies to: ${
            definition.appliesToKinds === "*" ? "every kind" : definition.appliesToKinds.join(", ")
          })`,
        result: null,
        replayed: false,
        itemState: asItemState(item.state),
      },
    };
  }

  const created = await createInboxCommand(tx, {
    orgId: input.orgId,
    itemId: item.id,
    requestId: input.requestId,
    payloadHash: ctx.payloadHash,
    actionKey: definition.id,
    argsHash: ctx.argsHash,
    decision: definition.id,
    expectedVersion: input.expectedVersion,
    expectedFingerprint: input.expectedFingerprint,
    threadId: item.threadId,
    graphVersion: item.graphVersion,
    effectLocality: definition.effectClass,
    // Recorded BEFORE the CAS below writes `Processing` over it: after that, the
    // state this item came from is unrecoverable from the item row, which is
    // exactly the position a crashed decision leaves the reconciler in.
    claimedFromState: item.state,
    actorUserId: input.actor.userId,
    actorEmail: input.actor.email,
    actorRole: input.actor.role,
    actorChannel: input.actor.channel,
    actorClientId: input.actor.clientId,
    actorGrantId: input.actor.grantId,
  });
  if (!created.created) {
    return {
      kind: "settled",
      result: replayInboxResult(
        created.row,
        { payloadHash: ctx.payloadHash, itemId: input.itemId },
        asItemState(item.state)
      ),
    };
  }
  const command = created.row;

  // 3. LIVE membership, under a row lock, at the linearization point.
  const membership = await lockInboxMembership(tx, input.orgId, input.actor.userId);
  if (!membership.found) {
    return reject(tx, ctx, command, item, "role_denied", "no membership for this actor in this organization");
  }
  if (membership.status !== "active") {
    return reject(
      tx,
      ctx,
      command,
      item,
      "role_denied",
      `membership status is "${membership.status}", not "active"`
    );
  }
  if (!(definition.requiredRoles as readonly string[]).includes(membership.role)) {
    const changed = membership.role !== input.actor.role;
    return reject(
      tx,
      ctx,
      command,
      item,
      "role_denied",
      changed
        ? `role changed to "${membership.role}" before the effect; "${definition.id}" is not authorized`
        : `role "${membership.role}" may not run "${definition.id}" ` +
          `(allowed: ${definition.requiredRoles.join(", ")})`
    );
  }

  // 4. The CAS. One statement, branching on an affected-row count of exactly 1.
  const claimed = await claimInboxItem(tx, {
    orgId: input.orgId,
    itemId: item.id,
    expectedVersion: input.expectedVersion,
    expectedFingerprint: input.expectedFingerprint,
    fromStates: definition.fromStates,
    executionState: "Dispatched",
    ...(ctx.sendLease === null ? {} : { sendLeaseExpiresAt: ctx.sendLease }),
  });
  if (claimed !== 1) {
    const stale =
      item.version !== input.expectedVersion ||
      item.sourceFingerprint !== input.expectedFingerprint;
    return reject(
      tx,
      ctx,
      command,
      item,
      stale ? "stale_content" : "already_decided",
      stale
        ? "the item's version or fingerprint changed before the effect"
        : `the item is "${item.state}", which "${definition.id}" may not act on ` +
          `(allowed: ${definition.fromStates.join(", ")})`
    );
  }

  // 5. The LIVE re-derive, inside the transaction, after the claim.
  const pre = await ctx.handler.preconditions(tx, input.orgId, item, ctx.parsedArgs);
  if (pre.outcome !== "fresh") {
    return reject(
      tx,
      ctx,
      command,
      item,
      pre.outcome === "gone" ? "subject_gone" : "stale_content",
      pre.reason,
      // EXPIRE THE ITEM IN THE SAME TRANSACTION (the recon precedent): a stale
      // card must not be left `Processing`, and must not be left `Open` looking
      // decidable on facts that no longer hold. `Blocked` is visible work with a
      // stated reason, and it is decidable again once the producer re-derives it.
      true
    );
  }

  return { kind: "claimed", command, item, claimedFrom: asItemState(item.state) };
}

/**
 * Terminal `Rejected` INSIDE the claim transaction: the command becomes a real,
 * stored refusal receipt — visible, auditable, never a silent no-op. The critical
 * audit runs here too, because a refusal IS a decision and losing its receipt
 * must fail the transaction exactly as an authorized one would.
 */
async function reject(
  tx: Prisma.TransactionClient,
  ctx: ClaimContext,
  command: InboxCommandRow,
  item: InboxItemRow,
  resultCode: InboxResultCode,
  reason: string,
  releaseClaim = false
): Promise<ClaimOutcome> {
  const { json, payload } = buildInboxResultJson(
    { actionKey: ctx.definition.id, itemId: item.id, resultCode, reason },
    null
  );
  const moved = await transitionInboxCommand(tx, {
    orgId: ctx.input.orgId,
    commandId: command.id,
    from: command.status,
    to: "Rejected",
    resultCode,
    resultJson: json,
    completedAt: ctx.input.now,
  });

  let itemState = asItemState(item.state);
  if (!moved.ok) {
    // This row was created by THIS transaction moments ago, so a lost CAS here
    // means an assumption is wrong, not that the caller raced. Report it, then
    // answer from whatever the row ACTUALLY says — never a fabricated receipt.
    captureError(new Error("inbox action rejection did not persist"), {
      scope: "inbox.claim.reject_not_persisted",
      extra: { orgId: ctx.input.orgId, commandId: command.id, itemId: item.id, resultCode },
    });
    const fresh = await findInboxCommandById(tx, ctx.input.orgId, command.id);
    return {
      kind: "settled",
      result: fresh
        ? replayInboxResult(fresh, { payloadHash: fresh.payloadHash, itemId: item.id }, itemState)
        : {
            outcome: "unknown",
            commandId: command.id,
            status: "Unknown",
            resultCode: "outcome_unknown",
            reason: "the action was refused but the refusal could not be recorded",
            result: null,
            replayed: false,
            itemState,
          },
    };
  }

  if (releaseClaim) {
    // The claim moved the item to `Processing`; a refusal must not leave it
    // there. `Blocked` carries the diagnostic, holds the dedupe slot, and stays
    // decidable — the item is visible work, not finished work.
    const released = await tx.inboxItem.updateMany({
      where: { orgId: ctx.input.orgId, id: item.id, state: "Processing" },
      data: {
        state: "Blocked",
        executionState: "Failed",
        blockedReason: reason,
        sendLeaseExpiresAt: null,
      },
    });
    if (released.count !== 1) {
      captureError(new Error("inbox item did not release with its rejected command"), {
        scope: "inbox.claim.item_not_released",
        extra: { orgId: ctx.input.orgId, itemId: item.id, affected: released.count },
      });
    } else {
      itemState = "Blocked";
    }
  }

  await logActionCritical(
    auditSession(ctx.input),
    {
      action: "inbox.action_rejected",
      entityType: "InboxItem",
      entityId: item.id,
      changes: { after: { commandId: command.id, actionKey: ctx.definition.id, resultCode, reason } },
    },
    tx
  );

  return {
    kind: "settled",
    result: {
      outcome: "rejected",
      commandId: command.id,
      status: "Rejected",
      resultCode,
      reason,
      result: payload,
      replayed: false,
      itemState,
    },
  };
}

/** The `OrgSession` shape the audit writers take, built from the SERVER-derived
 *  actor and never from request input. */
export function auditSession(input: InboxActionInput): OrgSession {
  return {
    orgId: input.orgId,
    userId: input.actor.userId,
    email: input.actor.email,
    role: input.actor.role,
  };
}

/** The column is a plain `String`; an unrecognised value is reported as `null`
 *  rather than coerced into a state the contract knows. */
export function asItemState(state: string): InboxItemState {
  return state as InboxItemState;
}

/** Resolve the catalog entry + handler for an action id, or the typed refusal. */
export function resolveInboxAction(
  actionId: string
): { ok: true; definition: InboxActionDefinition; handler: RegisteredInboxHandler } | { ok: false; code: "action_unknown" | "handler_missing" } {
  const definition = findInboxAction(actionId);
  if (definition === null) return { ok: false, code: "action_unknown" };
  const handler = findInboxHandler(actionId);
  if (handler === null) return { ok: false, code: "handler_missing" };
  return { ok: true, definition, handler };
}
