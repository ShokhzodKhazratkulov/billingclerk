/**
 * OBSERVE-BEFORE-RESOLVE, as one pure function.
 *
 * > **An item resolves only from observed domain state. There is no code path
 * > from "the handler returned" to "the item is resolved."**
 * > — docs/INBOX_CONTRACT.md §6 (owner ruling D4)
 *
 * This module is that sentence's ONLY implementation. Both lanes settle through
 * it, and it is pure so the law can be tested exhaustively without a database:
 * given an observation, what may be written?
 *
 * THE FOUR RULES, and what each one is defending against:
 *
 *  1. `changed === false` ⇒ the item returns to the state it was CLAIMED FROM,
 *     `executionState: "Unverified"`, `resultCode: "ok_unverified"`, and
 *     `resolvedAt` stays null. The effect committed — that is not in doubt, it
 *     shares a commit with its receipt — but the domain read did not corroborate
 *     it, and an honest unknown outranks a comfortable lie.
 *  2. `Resolved` is reachable ONLY through rule 1's negation. There is no other
 *     branch that emits it, which is what makes the law checkable rather than
 *     merely stated.
 *  3. The claimed-from state, not a hardcoded `Open`, is what an unconfirmed
 *     observation restores. An `Escalated` card that failed its read-back must
 *     not be quietly demoted to `Open` — that is a silent de-escalation of the
 *     oldest work in the queue.
 *  4. An observation that asks for `Processing` is REFUSED and downgraded to the
 *     unverified path, because `Processing` means "a command holds this item"
 *     and no command will: this one is settling. Honouring it would strand the
 *     card where nobody can decide it and nothing will ever release it.
 *
 * PURE / CLIENT-SAFE (C-8): types only.
 */
import type { InboxItemState } from "./contract";
import type { InboxObservation } from "./actions/handler-contract";

export interface InboxSettlement {
  readonly itemState: InboxItemState;
  readonly executionState: "Verified" | "Unverified";
  readonly outcomeVerified: boolean;
  readonly resultCode: "ok" | "ok_unverified";
  readonly outcomeCode: string;
  readonly outcomeRef: string | null;
  readonly resolvedAt: Date | null;
  readonly outcomeVerifiedAt: Date | null;
  /** Set only when the observation was refused (rule 4) — the contradiction is
   *  recorded rather than argued about. */
  readonly driftReason: string | null;
}

export function settlementFromObservation(
  observation: InboxObservation,
  claimedFrom: InboxItemState,
  now: Date
): InboxSettlement {
  const refused = observation.itemState === "Processing";
  const confirmed = observation.changed && !refused;

  if (!confirmed) {
    return {
      itemState: claimedFrom,
      executionState: "Unverified",
      outcomeVerified: false,
      resultCode: "ok_unverified",
      outcomeCode: observation.outcomeCode,
      outcomeRef: observation.outcomeRef,
      resolvedAt: null,
      outcomeVerifiedAt: null,
      driftReason: refused
        ? `the handler's observation asked for "Processing", which would strand the item`
        : (observation.reason ?? "the domain read did not confirm the effect"),
    };
  }

  return {
    itemState: observation.itemState,
    executionState: "Verified",
    outcomeVerified: true,
    resultCode: "ok",
    outcomeCode: observation.outcomeCode,
    outcomeRef: observation.outcomeRef,
    // `resolvedAt` is stamped from the OBSERVATION, never from the dispatch.
    resolvedAt: observation.itemState === "Resolved" ? now : null,
    outcomeVerifiedAt: now,
    driftReason: null,
  };
}
