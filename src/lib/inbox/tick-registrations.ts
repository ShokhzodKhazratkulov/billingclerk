/**
 * TICK-HOOK REGISTRATIONS — side-effect imports only.
 *
 * Each imported module calls `registerInboxTickHook(...)` at module scope
 * (the two-line recipe in `./tick-hooks.ts`'s header). A registry whose
 * registering module is never imported registers nothing, so these imports
 * ARE the wiring. `tick.ts` imports THIS file once; add new hook modules
 * here, never in `tick.ts` (it sits against the LOC ceiling).
 *
 * SERVER-ONLY, and R11 is where that stopped being merely true and started
 * being ENFORCED. This module's side-effect imports reach `graphs/drain` and,
 * through the hooks, `withOrg → db → pg`. A client component that imported it
 * would break `npm run build` with "Can't resolve 'dns'/'fs'" while `tsc` and
 * `vitest` stayed green — DEFECT_LOG C-8 exactly.
 *
 * The graph quarantine guard has TWO rules: an importer must be named in
 * `ALLOWED_IMPORTERS`, AND it must itself open with `import "server-only"`.
 * This file satisfied neither: the allowlist named `tick.ts` (which stopped
 * carrying the import when R10 split the two files), and this file carried no
 * marker. Both halves fixed here; the guard has been red on `main` since the
 * split, which is measured, not inferred — see `quarantine.test.ts`'s note.
 */
import "server-only";

// R3 × R5 INTEGRATION POINT. Side-effect import only — `pipeline-alarms.ts`
// registers its "pipeline-signal-watch" hook (close signal windows + the full
// alarm suite) at module load. A registry whose registering module is never
// imported registers nothing; this import IS the wiring. See
// `./tick-hooks.ts`'s header for the two-line recipe this satisfies.
import "@/lib/inbox/pipeline-alarms";

// R10 × R5. Same side-effect-import recipe: `drain.ts` registers the
// "graph-thread-drain" hook at module load, so this line IS the wiring. It
// imports no LangGraph — the drain reads and deletes checkpoint ROWS, it never
// compiles a graph — so this does not pull the graph runtime into the tick.
import "@/lib/graph/graphs/drain";

// R8 — the closure verifier and the snooze-expiry sweep register their own
// tick hooks at import time (`./closure-verifier.ts`, `./snooze-expiry.ts`);
// these side-effect imports are what makes those registrations actually run,
// same recipe as the R3 integration point above.
import "@/lib/inbox/closure-verifier";
import "@/lib/inbox/snooze-expiry";

// R11 — THE STALE-ESCALATION STAGE. Same side-effect-import recipe:
// `escalation.ts` registers "stale-escalation" at module load. Without this line
// `Escalated` stays a state the contract promises, the read path lists, the
// executor accepts — and that nothing can ever reach. It matters more after R11,
// which deleted the AR agent's 7-day age expiry ON THE GROUNDS that age promotes
// a tier here instead.
import "@/lib/inbox/escalation";

// R7 — THE RECONCILER IS ARMED. This import is the wiring: `./reconcile-hook.ts`
// registers `reconcile-inbox-commands` at module scope, and a registry whose
// registering module is never imported registers nothing. Without this line the
// hook array is empty and a command whose process died between its committed
// effect and its observation stays `Processing` forever.
import "./reconcile-hook";

// Advisory AI judgment over newly-created or changed cards. The hook itself
// dynamically imports the graph so this registration path stays lightweight.
import "./intelligence-hook";

// Proactive, in-app-only available-freight alerts. Up to ten due watches drain
// in a bounded, rate-budgeted fan-out; the hook starts only when two Mapbox
// waves plus DB headroom fit, so Inbox engines keep the primary latency budget.
import "@/lib/trips/opportunity-watch-hook";
