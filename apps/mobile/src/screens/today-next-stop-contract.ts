/**
 * What the Today NEXT STOP card DECIDES.
 *
 * ZERO server imports and zero durable-store imports, so all of it is asserted
 * in node — `apps/mobile` has no React renderer and collects `*.test.ts` only.
 *
 * The card answers ONE question: what is this stop asking of the driver right
 * now. It is deliberately not a load summary. Anything it cannot derive from
 * the loads payload it does not draw — there is no appointment-window column,
 * no ETA column and no routing service in this system, and drawing a time
 * nobody computed is a fabricated signal (C-31).
 */
import { effectiveStopAction } from '@/offline/driver-outbox-contract';
import type { DriverIntent } from '@/offline/driver-outbox-types';
import type { DriverWorkflowCommand, MobileLoad } from '@/domain/types';
import { refusalCopyFor } from '@/domain/refusal';

export const NEXT_STOP_COPY = {
  accept: 'Accept assignment',
  arrivePickup: 'Arrived — start pickup',
  arriveDelivery: 'Arrived — start delivery',
  open: 'Open stop',
  fullInstructions: 'Full instructions',
  needsAttention: 'Needs attention',
  syncing: 'Syncing saved work',
  waiting: (count: number) =>
    count === 1 ? '1 item waiting to send' : `${count} items waiting to send`,
  finishStop: (deviceName: string) =>
    `Saved on this ${deviceName} — finish the stop to send it`,
  tryAgain: 'Try again',
  seeWhy: 'See what went wrong',
  /** While `retryNow` is in flight. The control is the ONLY thing on the card
   *  that changed, so it has to say so. */
  retrying: 'Sending…',
  /** The send went through and nothing is refused any more. */
  retrySent: 'Sent',
  /** Still refused, with the refusal's own headline appended. */
  retryRefused: (headline: string) => `Still refused — ${headline}`,
} as const;

export type NextStopAction =
  /** Fires in place. No navigation — the driver is standing at the gate. */
  | {
      kind: 'command';
      label: string;
      command: DriverWorkflowCommand;
      captureLocation: boolean;
    }
  /** Pushes the Stop Workspace, where the work itself happens. */
  | { kind: 'open'; label: string }
  /**
   * The server refused something this phone is holding.
   *
   * A THIRD kind rather than a disabled `command`: re-enqueuing is a no-op (the
   * intent is already there under its own requestId), so the button cannot mean
   * "send it again". It means "bring the retry forward", which is `retryNow`,
   * and only for a refusal the queue is still armed for.
   */
  | {
      kind: 'attention';
      label: string;
      command: DriverWorkflowCommand;
      retryable: boolean;
    };

/**
 * The one thing this stop is asking for, INTENTS INCLUDED.
 *
 * `intents` is what makes a queued arrival worth anything to the driver: with it
 * the card reads the state this load is in once the commands still sitting in
 * this phone's outbox are counted, so tapping "Arrived" opens the workspace at
 * once instead of erroring on a dead radio. Defaulted to empty so a caller with
 * no queue reads exactly the server's answer.
 *
 * `arrive-*` carries `captureLocation` because arrival is the moment the
 * coordinate means something; every other command fires without one rather than
 * asking iOS for a fix it has no use for. The fix is now taken at ENQUEUE, which
 * is the only time the driver is where the record says they are.
 *
 * `recover` keeps the server's own `nextActionLabel`. It is the fallback for a
 * stop whose second command the sync layer could not chain, not a legacy state
 * — see `stopActionForState`.
 */
export function nextStopAction(
  load: MobileLoad,
  intents: readonly DriverIntent[] = []
): NextStopAction {
  const action = effectiveStopAction(load.workflow.state, intents, load.cargoInspectionPolicy ? "external" : "native");
  if (action.kind === 'attention') {
    return {
      kind: 'attention',
      label: action.retryable ? NEXT_STOP_COPY.tryAgain : NEXT_STOP_COPY.seeWhy,
      command: action.command,
      retryable: action.retryable,
    };
  }
  switch (action.kind) {
    case 'acknowledge':
      return {
        kind: 'command',
        label: NEXT_STOP_COPY.accept,
        command: action.command,
        captureLocation: false,
      };
    case 'arrive':
      return {
        kind: 'command',
        label:
          action.command === 'arrive-pickup'
            ? NEXT_STOP_COPY.arrivePickup
            : NEXT_STOP_COPY.arriveDelivery,
        command: action.command,
        captureLocation: true,
      };
    case 'recover':
      return {
        kind: 'command',
        label: load.workflow.nextActionLabel ?? NEXT_STOP_COPY.open,
        command: action.command,
        captureLocation: false,
      };
    case 'work':
    case 'none':
      return { kind: 'open', label: NEXT_STOP_COPY.open };
  }
}

/**
 * The counters this card reads. Structural rather than imported, so the module
 * keeps no path into the durable store.
 */
export interface NextStopSyncCounts {
  pending: number;
  blocked: number;
  syncing: number;
  needsAttention: number;
  awaitingCloseout: number;
  /** The refusal's machine reason code (e.g. "inspection_missing") — never
   *  shown to the driver directly; see `refusalHeadline` below. */
  reason: string | null;
  /** The server's own prose for the refusal, or null. The fallback when
   *  `reason` is a code this build has no copy for. */
  reasonError: string | null;
  /**
   * The refusal's stored payload, verbatim from the wire.
   *
   * Required, not optional: `invalid_state` is two opposite refusals under one
   * name and only this payload's direction separates them (C-44). A counts
   * object that could omit it is a call site that can silently resolve the
   * wrong half.
   */
  reasonDetail: unknown;
  /**
   * The status of the row the three fields above came from.
   *
   * Required for the same reason `reasonDetail` is. This function branches on
   * `blocked` before `needsAttention`, and the summary used to hand up
   * whichever refusal it met first across both: a load with a blocked
   * `assignment_changed` and a needs-attention `cod_unresolved` printed
   * "Needs attention" over the COD headline, which describes the refusal that
   * is not being reported (D-2026-0909-8).
   */
  reasonStatus: 'blocked' | 'needs_attention' | null;
}

/**
 * FIX (M-34): the driver-facing headline for a refusal, NEVER the raw
 * `reason` code. `refusalCopyFor` wins when this build recognizes the reason;
 * the server's own prose (`reasonError`) is the fallback for a reason a
 * newer server grew that this build has no copy for. When neither exists,
 * the caller falls back to the generic "Needs attention" — a snake_case
 * token must never reach the screen.
 *
 * Exported because the retry control's settled line quotes the same sentence:
 * two places saying "what is wrong with this load" must not word it twice.
 */
export function refusalHeadline(counts: NextStopSyncCounts): string | null {
  return (
    refusalCopyFor(counts.reason, counts.reasonDetail)?.headline ??
    counts.reasonError
  );
}

/**
 * The headline ONLY when it describes the branch the caller is taking.
 *
 * A summary carries one refusal, and a load can hold two at once. Reading the
 * reason without checking whose it is prints a sentence about the other
 * refusal beside a count of this one, which is worse than the bare fallback:
 * the bare fallback says less, this says something untrue.
 */
export function matchedRefusalHeadline(
  counts: NextStopSyncCounts,
  status: 'blocked' | 'needs_attention'
): string | null {
  return counts.reasonStatus === status ? refusalHeadline(counts) : null;
}

/**
 * The refusal sentence the sync line itself is showing, or null.
 *
 * Exported because the retry control quotes the SAME sentence back after a
 * pass (`NEXT_STOP_COPY.retryRefused`). Two surfaces answering "what is wrong
 * with this load" from different branches is how one of them ends up quoting a
 * refusal the other is not reporting.
 */
export function syncLineHeadline(counts: NextStopSyncCounts | undefined): string | null {
  if (!counts) return null;
  if (counts.blocked > 0) return matchedRefusalHeadline(counts, 'blocked');
  if (counts.needsAttention > 0) {
    return matchedRefusalHeadline(counts, 'needs_attention');
  }
  return null;
}

/**
 * The honest-state line, and the ORDER is the whole content of this function.
 *
 * Never a max or a sum across the counters: those are different conditions with
 * different owners, and one roll-up would report a load that is both syncing
 * and refused as whichever number happened to be larger. Branching in severity
 * order means the driver is told the thing they have to act on first.
 *
 * Null when the load has no outstanding work at all. There is deliberately no
 * "Saved on this iPhone" fallback: a summary only exists while a non-done
 * command does, so a load with nothing queued has nothing saved here, and
 * saying otherwise would claim custody of evidence that does not exist.
 */
export function nextStopSyncLine(
  counts: NextStopSyncCounts | undefined,
  deviceName: string
): string | null {
  if (!counts) return null;
  if (counts.blocked > 0) {
    const headline = matchedRefusalHeadline(counts, 'blocked');
    return headline
      ? `${NEXT_STOP_COPY.needsAttention} — ${headline}`
      : NEXT_STOP_COPY.needsAttention;
  }
  if (counts.needsAttention > 0) {
    return (
      matchedRefusalHeadline(counts, 'needs_attention') ??
      NEXT_STOP_COPY.needsAttention
    );
  }
  if (counts.syncing > 0) return NEXT_STOP_COPY.syncing;
  if (counts.pending > 0) return NEXT_STOP_COPY.waiting(counts.pending);
  // Held by the closeout gate, not a backlog: nothing is being sent and nothing
  // is wrong. The line names the action that releases it.
  if (counts.awaitingCloseout > 0) return NEXT_STOP_COPY.finishStop(deviceName);
  return null;
}

export interface InstructionPreview {
  lines: string[];
  /** Whether a disclosure is worth drawing at all. */
  hasMore: boolean;
}

/**
 * At most two lines of the facility instructions, plus whether there is more.
 *
 * Two, because this card is the driver's glance and the instructions are often
 * a paragraph. The disclosure is only offered when something is actually behind
 * it — a chevron over nothing is a control that does nothing.
 */
export function instructionPreview(
  instructions: string | null,
  limit = 2
): InstructionPreview {
  const text = instructions?.trim() ?? '';
  if (!text) return { lines: [], hasMore: false };
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return {
    lines: lines.slice(0, limit),
    hasMore: lines.length > limit,
  };
}

/**
 * WHAT THE RETRY CONTROL SAYS WHILE AND AFTER IT RUNS.
 *
 * The defect this exists for: "Try again" / "Sync" called `retryNow(load.id)`
 * and consumed nothing. The promise resolved somewhere off-screen, and a
 * refusal that came straight back re-rendered the SAME banner it had already
 * drawn — so a repeated refusal was byte-identical to a dead button. The smoke
 * run recorded exactly that ("tapped Sync: NOTHING happens ... confirmed
 * dead/inert control") on a control that was, in fact, running.
 *
 * `phase` is the screen's own local state; `headline` is read from the CURRENT
 * summary at render time, never captured before the await — a settled line
 * computed from a pre-retry snapshot would report the refusal the retry just
 * cleared (C-4).
 */
export type RetryPhase = 'idle' | 'pending' | 'settled';

export function retryFeedbackLine(input: {
  phase: RetryPhase;
  /** The refusal still standing AFTER the pass, or null when none is. */
  headline: string | null;
}): string | null {
  if (input.phase === 'idle') return null;
  if (input.phase === 'pending') return NEXT_STOP_COPY.retrying;
  return input.headline
    ? NEXT_STOP_COPY.retryRefused(input.headline)
    : NEXT_STOP_COPY.retrySent;
}
