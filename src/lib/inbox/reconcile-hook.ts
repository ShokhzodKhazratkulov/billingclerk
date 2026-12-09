/**
 * ARMING THE RECONCILER (R7) — the one registration, in its own module.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY THIS FILE EXISTS AT ALL
 * ────────────────────────────────────────────────────────────────────────────
 * Before this line ran, `./reconcile.ts` was complete, DB-tested, and NEVER
 * INVOKED BY ANYTHING. That is the shape that turns the local lane's one real
 * window — a process death between TX 1 (the committed effect + receipt) and
 * TX 2 (the observation) — from a transient state into a permanent one: a booked
 * payment sitting `Processing`/`Effected` forever, its money committed, its card
 * stuck, and nothing in the product ever looking at it again. R7 is the release
 * that makes those effects real money, so R7 is the release that must arm the
 * recovery.
 *
 * It is SEPARATE from `./reconcile.ts` because that module is at the LOC ceiling
 * and because the seam is real: that file decides what a stuck command means,
 * this one decides when the product asks. Splitting them also keeps the
 * recovery logic importable by a test WITHOUT the import registering a hook as a
 * side effect.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * PER-ORG AND BUDGET-AWARE
 * ────────────────────────────────────────────────────────────────────────────
 * The hook contract is already per-org (`tick.ts` fans out over its own cursored,
 * deadline-bounded org page), so this registration is a one-element call into
 * the tick-level wrapper rather than a second fan-out.
 *
 * THE BUDGET IS TWO CONSTANTS, both in `./reconcile.ts`:
 *  · `INBOX_COMMAND_STUCK_MS` (10 minutes) — nothing younger is even READ, so a
 *    command that is legitimately in flight is never interpreted;
 *  · `INBOX_RECONCILE_BATCH` (50) — one bounded, oldest-first page per org per
 *    tick, so a tenant with a thousand stuck rows cannot consume the tick.
 * Each row's writes are their own short transaction and every write is CAS-
 * guarded, so two overlapping ticks produce one transition.
 *
 * FAILURE POLICY: `tick.ts` isolates each hook per org and REPORTS a throw
 * without failing the tick. Correct here — a reconcile pass that could abort the
 * tick would let one tenant's stuck row stop every other tenant's schedule, and
 * `hookErrors` is counted in the tick's own result so a hook that stopped working
 * is visible rather than silent.
 *
 * THE IMPORT IS THE WIRING. A registry whose registering module is never
 * imported registers nothing, so `tick.ts` imports this file for its side effect
 * — and `tick.db.test.ts`'s hook assertions are what prove the array is
 * non-empty.
 */
import "server-only";

import { runInboxReconcileTick } from "./reconcile";
import { registerInboxTickHook } from "./tick-hooks";

/** Stable identifier used in error scopes and the tick route's JSON. */
export const INBOX_RECONCILE_HOOK_NAME = "reconcile-inbox-commands";

registerInboxTickHook({
  name: INBOX_RECONCILE_HOOK_NAME,
  run: async ({ orgId, now }) => {
    await runInboxReconcileTick([orgId], now);
  },
});
