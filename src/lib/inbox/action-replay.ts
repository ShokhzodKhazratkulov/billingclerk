/**
 * STORED-RESULT REPLAY — "what does an already-existing command mean".
 *
 * PURE over an `InboxCommand` row: nothing here executes, dispatches or writes.
 * That is the point — a replay must be reconstructible from the row alone, so a
 * retried `Idempotency-Key` can be answered by a process that never saw the
 * original request.
 *
 * WHY THE ITEM CHECK EXISTS ALONGSIDE THE HASH, i.e. why this is not redundant
 * belt-and-braces. MEASURED on the legacy path before its fix
 * (`src/lib/needs-attention/execute-command.ts:149-203`): the payload hash did
 * NOT include the item id, so replaying a key minted against item 1 against
 * item 2 hashed IDENTICALLY, matched, and returned item 1's verified-success
 * receipt with HTTP 200 while item 2 was never touched. This spine's
 * `payloadHash` includes `itemId` (schema comment on `InboxCommand.payloadHash`
 * says so explicitly), which protects every key minted from here on; the ROW
 * check below is what protects against a hash function that ever regresses,
 * because it compares the fact rather than a digest of it.
 */
import "server-only";

import {
  inboxCommandPollRef,
  parseInboxResultJson,
  type InboxActionResult,
  type InboxResultCode,
  type InboxResultPayload,
} from "./action-result";
import type {
  InboxCommandRow,
} from "./command-rows";
import type { InboxCommandStatus, InboxItemState } from "./contract";
import { isInboxCommandStatus } from "./command-state";

/** What a replay must match before the stored row may be handed back. Both
 *  fields in one object, so a caller cannot transpose two bare strings. */
export interface InboxReplayIdentity {
  readonly payloadHash: string;
  readonly itemId: string;
}

/**
 * Reconstruct the semantic result of an EXISTING command for the same
 * `Idempotency-Key`.
 *
 *  - different `payloadHash` OR different `itemId` → `conflict` (409). The
 *    stored command is left exactly as it is; a caller who reused a key for a
 *    different intent gets a conflict, never the other intent's result and never
 *    a second effect.
 *  - same key, same intent, still `Processing` → `processing` + a poll ref.
 *    REACHABLE ON BOTH LANES, and the local case is the interesting one: a local
 *    command IS committed `Processing` for the window between its effect
 *    transaction and its observation transaction. What is unreachable there is
 *    `Unknown` — the effect and the receipt share a commit, so a committed local
 *    `Processing` row means "the effect definitely happened and only the
 *    read-back is outstanding", which ./reconcile.ts settles by re-observing.
 *    (A concurrent duplicate landing in that window is exactly how a caller sees
 *    this branch.)
 *  - same key, same intent, terminal → that terminal result, `replayed: true`.
 */
export function replayInboxResult(
  row: InboxCommandRow,
  identity: InboxReplayIdentity,
  itemState: InboxItemState | null
): InboxActionResult {
  if (row.itemId !== identity.itemId || row.payloadHash !== identity.payloadHash) {
    return {
      outcome: "conflict",
      commandId: row.id,
      status: isInboxCommandStatus(row.status) ? (row.status as InboxCommandStatus) : "Processing",
      resultCode: "idempotency_key_conflict",
      result: null,
      replayed: false,
      itemState,
    };
  }

  const payload = parseInboxResultJson(row.resultJson);

  switch (row.status) {
    case "Succeeded":
      return {
        outcome: "succeeded",
        commandId: row.id,
        status: "Succeeded",
        // A stored `ok_unverified` must replay as `ok_unverified`: telling a
        // retry that the outcome was verified when the stored row says it was
        // not is the exact "comfortable lie" contract §6 forbids.
        resultCode: readSucceededCode(row.resultCode),
        outcomeVerified: readBoolean(payload, "outcomeVerified"),
        effectRef: row.effectRef,
        result: payload,
        replayed: true,
        itemState,
      };
    case "Failed":
      return {
        outcome: "failed",
        commandId: row.id,
        status: "Failed",
        resultCode: "effect_failed",
        reason: readString(payload, "reason") ?? "the effect was verified as failed",
        result: payload,
        replayed: true,
        itemState,
      };
    case "Rejected": {
      const resultCode = readRejectionCode(row.resultCode);
      const retryable = resultCode === "never_dispatched" ? ({ retryable: true } as const) : null;
      return {
        outcome: "rejected",
        commandId: row.id,
        status: "Rejected",
        resultCode,
        reason: readString(payload, "reason") ?? "the action was refused",
        result: payload,
        replayed: true,
        itemState,
        ...(retryable ?? {}),
      };
    }
    case "Unknown":
    case "Reconciled":
      return {
        outcome: "unknown",
        commandId: row.id,
        status: row.status,
        resultCode: row.status === "Reconciled" ? "reconciled" : "outcome_unknown",
        reason:
          readString(payload, "reason") ??
          "the outcome of this action is not authoritatively known",
        result: payload,
        replayed: true,
        itemState,
      };
    default:
      // `Processing`, or any value outside the closed vocabulary (the column is
      // a plain `String`): the honest answer is "still in flight, poll" — never
      // an invented terminal state.
      return {
        outcome: "processing",
        commandId: row.id,
        status: "Processing",
        resultCode: "processing",
        pollRef: inboxCommandPollRef(row.id),
        result: payload,
        replayed: true,
        itemState,
      };
  }
}

function readSucceededCode(resultCode: string | null): "ok" | "ok_unverified" {
  return resultCode === "ok_unverified" ? "ok_unverified" : "ok";
}

function readString(payload: InboxResultPayload | null, key: string): string | null {
  const value = payload?.[key];
  return typeof value === "string" ? value : null;
}

function readBoolean(payload: InboxResultPayload | null, key: string): boolean {
  return payload?.[key] === true;
}

/** A stored `resultCode` on a `Rejected` row, narrowed back to the rejection
 *  half of the vocabulary. An unrecognized/legacy value replays as
 *  `already_decided` — still a terminal refusal, never a permissive default. */
function readRejectionCode(resultCode: string | null): InboxResultCode {
  switch (resultCode) {
    case "stale_content":
    case "already_decided":
    case "subject_gone":
    case "role_denied":
    case "action_unknown":
    case "handler_missing":
    case "invalid_args":
    case "item_not_found":
    case "never_dispatched":
      return resultCode;
    default:
      return "already_decided";
  }
}
