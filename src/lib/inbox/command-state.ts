/**
 * THE CLOSED COMMAND TRANSITION DIAGRAM (docs/INBOX_CONTRACT.md §2), as a pure
 * function. Ported from `src/lib/needs-attention/command.ts`, whose shape has
 * held since Phase 4: legality is decided here, and the CAS that pins the
 * expected current status lives in ./command-store.ts. Two guards, in order —
 * "does this arrow exist at all", then "did I lose a race".
 *
 * ```
 *   Processing ──► Succeeded          (effect committed AND observed)
 *        │
 *        ├──────► Failed              (effect definitively did not happen)
 *        │
 *        ├──────► Rejected            (precondition/CAS refused it; no effect)
 *        │
 *        └──────► Unknown ──► Reconciled   (REMOTE lane only; the ONLY exit)
 * ```
 *
 * TERMINAL STATES ARE NEVER RE-ENTERED. `Succeeded`, `Failed`, `Rejected` and
 * `Reconciled` have zero outgoing arrows. A caller that "just needs" to move a
 * terminal row is asking to overwrite a receipt for an effect that already
 * happened.
 *
 * ON THE LOCAL LANE `Unknown` IS UNREACHABLE BY CONSTRUCTION — the effect, the
 * command receipt and the critical audit share ONE commit, so there is no window
 * in which an effect exists without a durable record of it. The arrow is kept in
 * the diagram because the REMOTE lane needs it (an SMTP call cannot be put in a
 * transaction); ./executor-local.ts never writes it, and `reconcile.ts` treats a
 * committed `Processing` command whose locality is `local` as an anomaly to
 * REPORT rather than a state to interpret.
 *
 * PURE MODULE (C-8): no imports but this package's own contract vocabulary.
 */
import { COMMAND_TERMINAL_STATES, type InboxCommandStatus } from "./contract";

const ARROWS: Readonly<Record<InboxCommandStatus, readonly InboxCommandStatus[]>> = {
  Processing: ["Succeeded", "Failed", "Rejected", "Unknown"],
  Unknown: ["Reconciled"],
  Succeeded: [],
  Failed: [],
  Rejected: [],
  Reconciled: [],
};

export function isInboxCommandStatus(value: string): value is InboxCommandStatus {
  return Object.prototype.hasOwnProperty.call(ARROWS, value);
}

export function isTerminalCommandStatus(value: string): boolean {
  return (COMMAND_TERMINAL_STATES as readonly string[]).includes(value);
}

export type InboxCommandTransition =
  | { readonly ok: true; readonly from: InboxCommandStatus; readonly to: InboxCommandStatus }
  | { readonly ok: false; readonly reason: string };

/**
 * Is `from → to` an arrow in the diagram? An unknown `from` (the column is a
 * plain `String`) is refused rather than defaulted — a status this code does not
 * recognise is not a status it may transition.
 */
export function transitionInboxCommandStatus(from: string, to: InboxCommandStatus): InboxCommandTransition {
  if (!isInboxCommandStatus(from)) {
    return { ok: false, reason: `unknown command status ${JSON.stringify(from)}` };
  }
  if (!ARROWS[from].includes(to)) {
    return { ok: false, reason: `illegal command transition ${from} → ${to}` };
  }
  return { ok: true, from, to };
}
