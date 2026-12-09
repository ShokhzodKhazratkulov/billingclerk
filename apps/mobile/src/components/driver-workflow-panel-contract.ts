/**
 * WHAT THE LOAD PANEL'S QUEUE BANNER SAYS, and whether it offers Sync at all.
 *
 * Lifted out of `driver-workflow-panel.tsx` because a decision drawn inside a
 * `.tsx` in this package is a decision nothing can test: `apps/mobile`'s vitest
 * runs in a node environment and collects `*.test.ts` only, so the banner's
 * three branches were asserted by nobody while the Today card's identical
 * branches were asserted line by line.
 *
 * The defect that moved it here (D-2026-0909-8). The panel consulted the
 * refusal copy only when `needsAttention > 0`. A BLOCKED row therefore printed
 * "1 sync command cannot be sent" over "1 pending command · retained through
 * relaunch" and drew a live Sync button, while the Today card one screen back
 * already named the reason. Every part of that is a promise the queue cannot
 * keep: a blocked command is never claimed again, so it is not retained
 * pending anything, and Sync cannot move it.
 *
 * ZERO server and zero store imports (C-8). `refusalCopyFor` is the same pure
 * table the Today card reads, and the counters arrive structurally so this
 * module keeps no path into the durable stores.
 */
import { refusalCopyFor } from '@/domain/refusal';

/** The per-load counters the panel reads, structurally. */
export interface PanelSyncCounts {
  pending: number;
  blocked: number;
  syncing: number;
  needsAttention: number;
  reason: string | null;
  reasonDetail: unknown;
  reasonError: string | null;
  /** Which row the refusal fields came from. A reason belonging to the other
   *  status is never printed on this branch. */
  reasonStatus: 'blocked' | 'needs_attention' | null;
}

export interface PanelSyncBanner {
  /** One line, sentence case, no trailing period. */
  headline: string;
  /** The second line, under the headline. */
  detail: string;
  /** Whether the banner is drawn in the danger tone. */
  alarming: boolean;
  /** Whether the Sync control is offered. False when nothing can move. */
  showSync: boolean;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/**
 * The refusal sentence, only when it belongs to the branch being drawn.
 *
 * The summary carries one refusal and a load can hold two at once, so the
 * status is checked before the words are used. The server's own prose is the
 * fallback for a reason this build has no copy for, exactly as on the Today
 * card, and it is only reached on the matching branch too.
 */
function matchedHeadline(
  counts: PanelSyncCounts,
  status: 'blocked' | 'needs_attention'
): string | null {
  if (counts.reasonStatus !== status) return null;
  return (
    refusalCopyFor(counts.reason, counts.reasonDetail)?.headline ??
    counts.reasonError
  );
}

/**
 * The banner, or null when the load has nothing queued.
 *
 * The branch order is the same severity order the Today card uses, and it has
 * to be: two surfaces reporting one queue in different orders is how a driver
 * is told two different things about one load in the same minute.
 *
 * `showSync` is the honest half. A blocked row cannot be claimed again for the
 * life of the install, so a pass over a load whose ONLY rows are blocked does
 * real work and changes nothing. The control is drawn when something else in
 * the queue can still move, and withheld when nothing can.
 */
export function panelSyncBanner(
  counts: PanelSyncCounts | undefined,
  deviceName: string
): PanelSyncBanner | null {
  if (!counts || counts.pending <= 0) return null;
  const movable = counts.pending - counts.blocked;
  if (counts.blocked > 0) {
    const reason = matchedHeadline(counts, 'blocked');
    const cannotSend = `${plural(counts.blocked, 'command')} cannot be sent`;
    return {
      // The reason leads when there is one, because it is the only part the
      // driver can act on. The count leads when there is not.
      headline: reason ?? `${cannotSend} and will not retry`,
      // NO "retained through relaunch" here. That sentence promises a queue
      // that drains itself, which is true of a pending command and false of
      // this one.
      detail: reason
        ? movable > 0
          ? `${cannotSend} and will not retry · ${plural(movable, 'command')} still waiting to send`
          : `${cannotSend} and will not retry. Call dispatch.`
        : movable > 0
          ? `${plural(movable, 'command')} still waiting to send`
          : 'Call dispatch.',
      alarming: true,
      showSync: movable > 0,
    };
  }
  if (counts.needsAttention > 0) {
    const reason = matchedHeadline(counts, 'needs_attention');
    const copy = refusalCopyFor(counts.reason, counts.reasonDetail);
    return {
      headline: reason ?? 'This load was refused — open it to see why',
      // This panel only ever renders INSIDE the open load, so "open the load"
      // would be an instruction the driver has already followed. Name the
      // actual next move instead.
      detail:
        counts.reasonStatus === 'needs_attention' && copy?.audience === 'driver-acts'
          ? 'Finish the vehicle below, then tap Sync'
          : 'Waiting on dispatch · retrying on its own',
      alarming: true,
      showSync: true,
    };
  }
  if (counts.syncing > 0) {
    return {
      headline: 'Syncing saved work',
      detail: `${plural(counts.pending, 'pending command')} · retained through relaunch`,
      alarming: false,
      showSync: true,
    };
  }
  return {
    headline: `Saved safely on this ${deviceName}`,
    detail: `${plural(counts.pending, 'pending command')} · retained through relaunch`,
    alarming: false,
    showSync: true,
  };
}
