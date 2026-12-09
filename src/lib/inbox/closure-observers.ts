/**
 * THE CLOSURE OBSERVER REGISTRY — one entry per `InboxItem.kind`, resolved at
 * runtime by `./closure-verifier.ts`.
 *
 * WHY THIS IS A DIFFERENT SHAPE FROM `./actions/handler-contract.ts`'s
 * `observe()`. A handler's `observe()` answers "did the EFFECT THIS COMMAND
 * JUST RAN land?" — it is called with an `InboxEffectRecord` built from a
 * committed `InboxCommand`, and nothing in this codebase can call it for an
 * item no command has ever touched. The closure verifier exists for the
 * OPPOSITE case: an item nobody has decided yet, or a decision from days ago,
 * where the WORLD changed underneath it with no command in between — the owner
 * paid the invoice by check, a broker's remittance landed through a channel
 * the app never saw. There is no command, so there is no `InboxEffectRecord`;
 * the observer here reads the DOMAIN directly, keyed by the item's own `kind`,
 * exactly the way `docs/INBOX_CONTRACT.md` §7's examples describe ("invoiceStatus
 * Paid AND paidDate AND paidAmountCents all set").
 *
 * A MUTABLE REGISTRY, NOT A STATIC ARRAY — mirrors `./tick-hooks.ts`, not
 * `./actions/handlers/index.ts`. Every domain producer (verify/recon/ar) that
 * will eventually register an observer here lives on a DIFFERENT branch than
 * this one (the R9+ cutover onto this spine has not landed), so a static array
 * that requires every reachable `kind` to have a registered observer at load
 * time would make THIS branch un-buildable the moment a sibling PR ships a new
 * kind before its observer does, or vice versa. A `kind` with no registered
 * observer is not a build error — it is the honest, first-class "we do not
 * know how to close this automatically yet" answer, and `./closure-verifier.ts`
 * counts and reports it (never guesses) per §7's own words.
 *
 * PURE-ISH / SERVER-ONLY: the registry itself holds no state a client could
 * read, but `ClosureObserver.observe` takes a `Prisma.TransactionClient`, so
 * this module is server-only by construction like every other reader here.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import type { InboxItemRow } from "./command-rows";
import type { InboxSummary } from "./actions/handler-contract";

/**
 * THE ASYMMETRY, APPLIED SYMMETRICALLY TO BOTH DIRECTIONS THE VERIFIER CAN ACT:
 *
 *  `satisfied`    — POSITIVE domain evidence the underlying condition holds.
 *                    An OPEN item may auto-resolve FROM this. A RESOLVED item's
 *                    own outcome is CONFIRMED by this (no-op).
 *  `contradicted` — POSITIVE domain evidence the underlying condition does NOT
 *                    hold. A RESOLVED item REOPENS from this. An OPEN item is
 *                    left open — there is nothing to close, and this is not a
 *                    reason to do anything else to it either.
 *  `unknown`      — no positive evidence either way (entity gone, ambiguous
 *                    read, nothing to compare against). NEVER acted on in
 *                    EITHER direction — D3: "absence of evidence may not"
 *                    close a card, and the same rule governs reopen: "we could
 *                    not re-confirm it" is not a contradiction.
 */
export const CLOSURE_VERDICTS = ["satisfied", "contradicted", "unknown"] as const;
export type ClosureVerdict = (typeof CLOSURE_VERDICTS)[number];

export interface ClosureObservation {
  readonly verdict: ClosureVerdict;
  readonly outcomeCode: string;
  readonly outcomeRef: string | null;
  /** Flat scalars only — the same law `InboxSummary` states
   *  (`actions/handler-contract.ts`). Stored verbatim on `InboxItem.observedState`. */
  readonly observedState: InboxSummary;
  readonly reason: string;
}

export interface ClosureObserver {
  readonly kind: string;
  observe(
    tx: Prisma.TransactionClient,
    orgId: string,
    item: InboxItemRow,
    now: Date
  ): Promise<ClosureObservation>;
}

const OBSERVERS = new Map<string, ClosureObserver>();

/** Register an observer. Idempotent by `kind`, so a module imported twice (a
 *  test re-import, a bundler duplicate) cannot register itself twice — the
 *  same guarantee `./tick-hooks.ts`'s `registerInboxTickHook` makes. */
export function registerClosureObserver(observer: ClosureObserver): void {
  OBSERVERS.set(observer.kind, observer);
}

export function findClosureObserver(kind: string): ClosureObserver | null {
  return OBSERVERS.get(kind) ?? null;
}

/** Test-only reset so one suite's registration cannot leak into another. */
export function clearClosureObserversForTest(): void {
  OBSERVERS.clear();
}
