/**
 * THE SEMANTIC RESULT of one inbox action attempt, and its HTTP mapping.
 *
 * A stored semantic result, reconstructible from the `InboxCommand` row ALONE
 * (`status` + `resultCode` + `resultJson` + `effectRef`), with no re-execution
 * and no reference to in-process state — because that is what a replayed
 * `Idempotency-Key` has to be answerable from, possibly by a process that never
 * saw the original request.
 *
 * PURE / CLIENT-SAFE (C-8): zod and two pure sibling modules only. The route
 * renders these codes and the R7 buttons switch on them, so nothing here may
 * reach `db` / `with-org` / `pg`.
 *
 * ON REUSING THE LEGACY `resultJson` VALIDATOR. `validateAttentionCommandResult`
 * is a PURE module (zod + its own types, no server imports) that already
 * implements this exact contract — flat JSON scalar map, UTF-8 8 KiB ceiling
 * measured with `TextEncoder`, and a refusal when `z.record` SILENTLY DROPS a
 * key such as `__proto__` instead of rejecting it. Forking it would be
 * DEFECT_LOG C-17 verbatim (the same rule fixed in one copy and not the other).
 *
 * **R11 DISCHARGED THE REMOVAL OBLIGATION THIS HEADER RECORDED.** The legacy
 * package is deleted (owner ruling D9's archive-by-rename), and that validator
 * MOVED into this package unchanged, as `./result-payload.ts` — it was not
 * re-implemented, and that file's header carries the proof.
 */
import {
  ATTENTION_COMMAND_RESULT_MAX_BYTES,
  validateAttentionCommandResult,
  type AttentionCommandResultPayload,
} from "./result-payload";
import type { InboxCommandStatus, InboxItemState } from "./contract";

export type InboxResultPayload = AttentionCommandResultPayload;
export const INBOX_RESULT_MAX_BYTES = ATTENTION_COMMAND_RESULT_MAX_BYTES;

// ---------------------------------------------------------------------------
// Result codes
// ---------------------------------------------------------------------------

export const INBOX_RESULT_CODES = [
  /** Effect committed AND the later domain read CONFIRMED it. */
  "ok",
  /**
   * Effect committed, and `observe()` did NOT confirm the change. The item stays
   * visible and un-resolved with `executionState: "Unverified"`. Contract §6: an
   * honest unknown outranks a comfortable lie. This is NOT a failure — the
   * effect is durable and its receipt is committed — it is a refusal to claim
   * closure the domain did not corroborate.
   */
  "ok_unverified",
  /** The effect definitively did not happen. */
  "effect_failed",
  /** REMOTE lane only: post-dispatch ambiguity. Never retried blindly. */
  "outcome_unknown",
  /** REMOTE lane only: in flight, poll the command. */
  "processing",
  /**
   * The item moved under the operator — a lost `(version, sourceFingerprint)`
   * CAS, or a live precondition re-derive that no longer holds. Named
   * `stale_content` after the recon precedent (`recon-agent/decide.ts`), which
   * expires the card in the same guarded write rather than booking what the
   * sweep would no longer offer.
   */
  "stale_content",
  /** Another actor holds or already decided this item. */
  "already_decided",
  /** The precondition re-derive found the subject GONE (deleted/void upstream). */
  "subject_gone",
  /** The action is not permitted for this actor's LIVE role. */
  "role_denied",
  /** An MCP grant was revoked or lost write capability before the effect. */
  "credential_denied",
  /** No such action in the catalog. */
  "action_unknown",
  /** The catalog has the action but no handler is registered for it. */
  "handler_missing",
  /** The args failed the action's own zod schema. */
  "invalid_args",
  /**
   * R7. The action is real, the caller may run it, and it does not apply to THIS
   * CARD CLASS — `appliesToKinds` does not name the item's `kind`.
   *
   * IT IS NOT `invalid_args` AND IT IS NOT `stale_content`. MEASURED while
   * building R7: posting `recon.book_short_pay` at an exact-match card passed
   * every other gate — the card had not moved, the live re-derive still said
   * `recon_mark_paid`, the role was fine — and was stopped only by a throw
   * inside the handler's own direction guard, i.e. by a 500. A refusal that
   * arrives as a server fault is a refusal nobody can act on and nothing can
   * distinguish from an outage.
   */
  "action_not_applicable",
  /** No such item in this tenant. */
  "item_not_found",
  /** Same `Idempotency-Key`, different payload. */
  "idempotency_key_conflict",
  /** REMOTE lane: reconciled from a stuck/unknown command. */
  "reconciled",
  /** REMOTE lane: proven never to have dispatched; safe to re-issue under a NEW key. */
  "never_dispatched",
] as const;

export type InboxResultCode = (typeof INBOX_RESULT_CODES)[number];

export function isInboxResultCode(value: unknown): value is InboxResultCode {
  return typeof value === "string" && (INBOX_RESULT_CODES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// The result union
// ---------------------------------------------------------------------------

interface InboxResultBase {
  readonly commandId: string | null;
  readonly resultCode: InboxResultCode;
  readonly result: InboxResultPayload | null;
  /** "this call did the work" vs "this call returned a stored result for the
   *  same Idempotency-Key" — visible to the caller instead of silently
   *  identical. */
  readonly replayed: boolean;
  /** The item state AFTER settling, so a client never has to guess. `null` when
   *  no item write happened (e.g. an unknown action). */
  readonly itemState: InboxItemState | null;
}

export type InboxActionResult =
  | (InboxResultBase & {
      readonly outcome: "succeeded";
      readonly commandId: string;
      readonly status: "Succeeded";
      readonly resultCode: "ok" | "ok_unverified";
      /** TRUE only when a LATER-transaction domain read confirmed the change
       *  (contract §6). `false` is what makes `ok_unverified` honest. */
      readonly outcomeVerified: boolean;
      /** The DOMAIN-side receipt — proof the effect landed in a table that is
       *  not the command ledger. */
      readonly effectRef: string | null;
    })
  | (InboxResultBase & {
      readonly outcome: "failed";
      readonly commandId: string;
      readonly status: "Failed";
      readonly reason: string;
    })
  | (InboxResultBase & {
      readonly outcome: "rejected";
      readonly status: "Rejected";
      readonly reason: string;
      /** Set ONLY where "no effect happened" is a DURABLE fact about the stored
       *  row — today exactly `never_dispatched`. The row stays terminal; the
       *  caller may re-issue under a NEW key. */
      readonly retryable?: true;
    })
  | (InboxResultBase & {
      readonly outcome: "unknown";
      readonly commandId: string;
      readonly status: "Unknown" | "Reconciled";
      readonly reason: string;
    })
  | (InboxResultBase & {
      readonly outcome: "processing";
      readonly commandId: string;
      readonly status: "Processing";
      readonly resultCode: "processing";
      readonly pollRef: string;
    })
  | (InboxResultBase & {
      readonly outcome: "conflict";
      readonly commandId: string;
      readonly status: InboxCommandStatus;
      readonly resultCode: "idempotency_key_conflict";
      readonly replayed: false;
    });

export type InboxActionOutcome = InboxActionResult["outcome"];

/** Where a caller polls a still-`Processing` remote command. One constant, so
 *  the route path and the reference handed to clients cannot drift. */
export function inboxCommandPollRef(commandId: string): string {
  return `/api/inbox/commands/${commandId}`;
}

// ---------------------------------------------------------------------------
// HTTP mapping
// ---------------------------------------------------------------------------

/**
 * 200 settled · 202 in flight · 403 authority · 404 no such item · 409 race or
 * idempotency conflict · 422 contract refusal.
 *
 * `ok_unverified` is deliberately a **200**: the effect committed and its
 * receipt committed with it, which is the whole promise of the local lane. What
 * the client must render differently is the `outcomeVerified: false` flag and
 * the item still being open — not an error status implying the click failed.
 */
export function httpStatusForInboxAction(result: InboxActionResult): number {
  switch (result.outcome) {
    case "succeeded":
      return 200;
    case "processing":
      return 202;
    case "unknown":
    case "conflict":
      return 409;
    case "failed":
      return 422;
    case "rejected":
      return httpStatusForInboxRejection(result.resultCode);
  }
}

function httpStatusForInboxRejection(resultCode: InboxResultCode): number {
  switch (resultCode) {
    case "role_denied":
    case "credential_denied":
      return 403;
    case "stale_content":
    case "already_decided":
    // A RETRYABLE conflict, not a contract refusal: the reconciler proved no
    // effect was dispatched, so the caller may re-issue under a NEW key. 422
    // would tell a client to stop.
    case "never_dispatched":
      return 409;
    case "item_not_found":
    case "subject_gone":
      return 404;
    case "invalid_args":
    case "action_unknown":
      return 400;
    // The action exists and the caller may run it; it is simply not a verb this
    // CARD CLASS accepts. A contract refusal, not a bad request body — retrying
    // with different arguments cannot help.
    case "action_not_applicable":
      return 422;
    default:
      // handler_missing and any future rejection code: an action-contract
      // refusal, never a silent 200.
      return 422;
  }
}

// ---------------------------------------------------------------------------
// resultJson
// ---------------------------------------------------------------------------

/**
 * THE RESERVED KEY NAMES of a stored `resultJson`.
 *
 * The system fields are written LAST and therefore WIN over a handler summary
 * that uses the same name — silently, since both are just strings in a flat map.
 * A handler whose summary carried an `effectRef` of its own would have it
 * overwritten by the executor's, and a reader could not tell. So the collision
 * is refused where it can be seen: `actions/handlers/index.ts` checks every
 * handler's DECLARED `summaryKeys` against this list at module load, and a
 * colliding handler does not load.
 */
export const INBOX_RESERVED_RESULT_KEYS: readonly string[] = [
  "actionKey",
  "itemId",
  "resultCode",
  "effectRef",
  "outcomeCode",
  "outcomeVerified",
  "reason",
  "reconciledBy",
  "resultTruncated",
];

/**
 * Build the stored `resultJson` for a command row.
 *
 * REFUSES RATHER THAN TRUNCATES. If a handler hands back a payload that is too
 * large or not a flat scalar map, the SUMMARY is dropped and only the closed
 * system fields are stored, with `resultTruncated: true` recording that a
 * summary existed and was refused. A silently truncated JSON string is
 * unparseable on replay, and a replay that cannot parse its own receipt is how a
 * settled command reads back as `Processing`.
 *
 * WHAT `resultTruncated` COSTS, stated plainly rather than hidden: the effect
 * record is what a LATER `observe()` reads, so a truncated one leaves recovery
 * blind. `reconcile.ts` detects the flag, refuses to launder it through an
 * observation that could only ever say "unchanged", settles the item
 * `ok_unverified` with the truthful `driftReason`, and raises it — a handler
 * whose summary does not fit the 8 KiB law is a bug in that handler.
 */
export function buildInboxResultJson(
  fields: {
    actionKey: string;
    itemId: string;
    resultCode: InboxResultCode;
    effectRef?: string | null;
    outcomeCode?: string | null;
    outcomeVerified?: boolean;
    reason?: string | null;
    reconciledBy?: string | null;
  },
  summary: Record<string, unknown> | null
): { json: string; payload: InboxResultPayload } {
  const base: Record<string, string | number | boolean | null> = {
    actionKey: fields.actionKey,
    itemId: fields.itemId,
    resultCode: fields.resultCode,
  };
  if (fields.effectRef !== undefined) base.effectRef = fields.effectRef;
  if (fields.outcomeCode !== undefined) base.outcomeCode = fields.outcomeCode;
  if (fields.outcomeVerified !== undefined) base.outcomeVerified = fields.outcomeVerified;
  if (fields.reason !== undefined && fields.reason !== null) base.reason = fields.reason;
  if (fields.reconciledBy !== undefined && fields.reconciledBy !== null) {
    base.reconciledBy = fields.reconciledBy;
  }

  if (summary !== null) {
    const candidate = { ...summary, ...base };
    const validated = validateAttentionCommandResult(candidate);
    if (validated.ok) {
      return { json: validated.json, payload: candidate as InboxResultPayload };
    }
  }

  const fallback = summary === null ? base : { ...base, resultTruncated: true };
  const validated = validateAttentionCommandResult(fallback);
  if (validated.ok) return { json: validated.json, payload: fallback as InboxResultPayload };
  // Unreachable with the closed field set above, and never a throw at this
  // depth: an unserializable receipt must not roll back a committed effect.
  return { json: JSON.stringify(base), payload: base as InboxResultPayload };
}

export function parseInboxResultJson(json: string | null): InboxResultPayload | null {
  if (json === null) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    const validated = validateAttentionCommandResult(parsed);
    return validated.ok ? (parsed as InboxResultPayload) : null;
  } catch {
    return null;
  }
}
