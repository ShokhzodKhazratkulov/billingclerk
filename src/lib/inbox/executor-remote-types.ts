/**
 * The two shapes the remote lane's happy path and its ambiguity terminal both
 * need, in a module that depends on neither.
 *
 * `./executor-remote.ts` runs the sandwich; `./executor-remote-unknown.ts`
 * settles the case it cannot resolve. Each needs `RemoteClaim` and
 * `UnknownSettleOptions`, and importing either from the other would be a cycle
 * that resolves under ESM and can break under Turbopack with `tsc` and `vitest`
 * green the whole way (the C-8-adjacent trap `ar-agent/dunning-payload.ts` was
 * extracted to avoid). This is the shared leaf both sides depend on.
 *
 * Types only — no runtime code, so it can be imported from anywhere on the
 * server without pulling anything in.
 */
import type { InboxItemState } from "./contract";
import type { InboxCommandRow, InboxItemRow } from "./command-rows";
import type {
  InboxEffectResult,
  InboxRemoteExecuteContext,
} from "./actions/handler-contract";

export interface RemoteClaim {
  readonly command: InboxCommandRow;
  readonly item: InboxItemRow;
  /** The state the item was claimed FROM. An unconfirmed observation returns it
   *  here rather than to a hardcoded `Open`, so an `Escalated` card is never
   *  quietly demoted by a failed read-back. */
  readonly claimedFrom: InboxItemState;
}

/**
 * How an `Unknown` settle is told whether a dispatch was ATTEMPTED.
 *
 * `dispatched: null` means the irreversible call is BELOW the line that failed —
 * a lost lease renewal, a claim that never returned. Nothing left the process,
 * so nothing is recorded: writing send history there would spend a four-day
 * cooldown on a message that never existed.
 *
 * Non-null means bytes MAY have gone out, and the handler's `recordOutcome`
 * runs with `verified: "unknown"` inside the settle transaction — so the
 * ambiguity becomes history instead of silence, which is what stops the AR
 * proposer re-offering the same rung tomorrow.
 */
export interface UnknownSettleOptions {
  readonly clearSendLease: boolean;
  readonly dispatched: {
    readonly remoteCtx: InboxRemoteExecuteContext<unknown>;
    readonly effect: InboxEffectResult;
  } | null;
}
