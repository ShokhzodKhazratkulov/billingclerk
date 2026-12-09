/**
 * THE TICK'S PER-ORG HOOK ARRAY — the integration point R3 (signals / drought /
 * signal-window closing) plugs into.
 *
 * WHY A REGISTRY AND NOT AN IMPORT. `src/lib/inbox/signals.ts` is being built on
 * a SIBLING branch (`feat/inbox-r3-signals-drought`) and does not exist on this
 * branch's base. Importing a module that is not there would make this branch
 * un-buildable and would couple two independently reviewable slices into one
 * merge. So the tick calls whatever is registered here and nothing else; R3's
 * merge adds exactly one registration and one import line and wires itself in.
 *
 * ── HOW R3 WIRED ITSELF (landed in `pipeline-alarms.ts`) ─────────────────────
 *   1. `src/lib/inbox/pipeline-alarms.ts` (the module that owns BOTH the
 *      closer, via `signals.ts`'s `closeSignalWindowsInTx`, and the alarm
 *      evaluators) calls:
 *        registerInboxTickHook({
 *          name: "pipeline-signal-watch",
 *          run: async ({ orgId, now, remainingMs }) => { … runInboxSignalWatch(orgId, now, { budgetMs }) … },
 *        });
 *   2. `src/lib/inbox/tick.ts` imports `"@/lib/inbox/pipeline-alarms"` for its
 *      side effect. A registry whose registering module is never imported
 *      registers nothing — the import is the wiring, and it belongs in the
 *      diff that adds the hook.
 *
 * FAILURE POLICY. A hook is observability/derivation, never money: `tick.ts`
 * isolates each one and reports it, and a throwing hook never fails the tick or
 * the engine run that preceded it.
 */
import "server-only";

export interface InboxTickHookContext {
  readonly orgId: string;
  /** The tick's frozen instant — hooks must not read their own clock, or two
   *  rows written by the same pass can disagree about when it happened. */
  readonly now: Date;
  /** The calling tick's remaining per-org wall-clock budget (ms) at the
   *  moment this hook starts (`tick.ts`'s `runOrgTick`, the same clock its
   *  own schedule loop bounds itself by). A hook that runs a bounded
   *  sub-operation must slice ITS OWN budget from this — never assume it owns
   *  whatever is left of the tick's overall ceiling. `undefined` only when a
   *  caller (a bespoke test harness) does not model a budget at all, in which
   *  case a hook should fall back to its own small conservative default. */
  readonly remainingMs?: number;
}

export interface InboxTickHook {
  /** Bounded, stable identifier used in error scopes and the route's JSON. */
  readonly name: string;
  readonly run: (ctx: InboxTickHookContext) => Promise<void>;
}

const HOOKS: InboxTickHook[] = [];

/** Register a hook. Idempotent by `name`, so a module imported twice (a test
 *  re-import, a bundler duplicate) cannot double-run its own hook. */
export function registerInboxTickHook(hook: InboxTickHook): void {
  const existing = HOOKS.findIndex((h) => h.name === hook.name);
  if (existing >= 0) HOOKS[existing] = hook;
  else HOOKS.push(hook);
}

/** The registered hooks, in registration order. */
export function inboxTickHooks(): readonly InboxTickHook[] {
  return HOOKS;
}

/** Test-only reset so one suite's registration cannot leak into another. */
export function clearInboxTickHooksForTest(): void {
  HOOKS.length = 0;
}
