/**
 * One wedged store must not strand the others.
 *
 * ZERO server imports and zero durable-store imports (C-8), so every decision
 * here is asserted in node.
 *
 * THE DEFECT THIS EXISTS FOR. `offline-sync-provider`'s pass ran four queues —
 * inspection, driver commands, operations messages, PTI — as one straight-line
 * async body. Each store deliberately FAILS LOUD on a document it cannot read:
 * `readOutboxUnsafe` throws "Saved driver commands are unreadable" rather than
 * silently discarding a driver's queued work, and the inspection and PTI stores
 * do the same. In isolation that is right. In COMPOSITION it was catastrophic:
 * one corrupt or version-bumped document threw out of the middle of the pass, so
 * everything after it — the remaining queues, every C-4 invalidation, the
 * summary refresh, and the arming of the only self-retry timer the app has —
 * never ran again, on any trigger, for the life of the install. And the caller
 * is `void syncNow()`, so the rejection was swallowed: no crash, no banner,
 * nothing. A driver's messages and PTI submissions would sit undelivered with
 * the app reporting itself perfectly healthy.
 *
 * Two rules follow, and both are load-bearing:
 *
 *  1. Every queue runs inside its own boundary, so a thrower costs only itself.
 *  2. A swallowed failure must SURFACE. Isolating without reporting converts a
 *     loud stall into a silent one, which is strictly worse — the queue is just
 *     as stuck and now nothing says so.
 *
 * THE SECOND DEFECT (F2). Rule 1 was written for a queue that THROWS, and a
 * `try/catch` does not catch a HANG. iOS leaves a socket open for minutes on a
 * captive portal or a half-open LTE connection, and every request in the sync
 * engine was unbounded — so the pass never reached `setSyncFailures`, never
 * armed the retry timer, and never released `running.current`, into which every
 * later trigger then coalesced. One wedged socket and the app stopped syncing
 * for good, silently, exactly as if it were healthy. A boundary that only
 * catches throws is a boundary against half the failures. The deadline below is
 * the other half.
 */
import { SYNC_QUEUE_DEADLINE_MS, withDeadline } from '@/lib/request-deadline';

/** The queues one sync pass drains. Named so a failure can say WHICH. */
export type SyncQueueName =
  | 'inspection'
  | 'driver-commands'
  | 'trip-commands'
  | 'operations'
  | 'pti'
  | 'external-inspection';

export interface SyncQueueFailure {
  queue: SyncQueueName;
  message: string;
}

/**
 * What the driver is told, in their words, about a queue that cannot run.
 *
 * Deliberately NOT the thrown message alone. "Saved driver commands are
 * unreadable" is written for whoever reads a log; it does not tell a driver
 * whether their work is gone, whether the rest of the app still works, or what
 * to do. These sentences answer the question they actually have.
 */
const QUEUE_COPY: Record<SyncQueueName, string> = {
  "external-inspection": "Saved broker inspection answers on this phone could not sync",
  inspection: 'Saved inspection work on this iPhone cannot be read',
  'driver-commands': 'Saved stop commands on this iPhone cannot be read',
  'trip-commands': 'Saved Trip actions on this iPhone cannot be read',
  operations: 'Saved messages on this iPhone cannot be read',
  pti: 'Saved inspection reports on this iPhone cannot be read',
};

/** What a queue that never answered is called in the failure list. */
export const QUEUE_TIMEOUT_MESSAGE =
  'This queue stopped responding and was left for the next sync.';

/**
 * The banner line for a wedged store, or null when everything drained.
 *
 * Names the FIRST failure and counts the rest rather than concatenating: a
 * banner is one line on a phone held in one hand at a gate, and four stacked
 * sentences are read as none. The instruction is the same whichever store it
 * is, and it is the honest one — the work is still on the device, and support
 * needs the install kept rather than reinstalled.
 */
export function syncFailureNotice(
  failures: readonly SyncQueueFailure[]
): string | null {
  if (failures.length === 0) return null;
  const [first] = failures;
  const others =
    failures.length > 1 ? ` (+${failures.length - 1} more)` : '';
  return `${QUEUE_COPY[first.queue]}${others} — keep the app installed and contact support. Everything else is still sending.`;
}

/**
 * Run one queue inside its own boundary.
 *
 * Returns `undefined` on failure rather than rethrowing, so the caller's
 * straight-line code keeps going, and records the failure through `onFailure`
 * so it can reach the driver. NEVER swallows silently — that is the failure
 * mode this module exists to remove, and a caller that passes a no-op
 * `onFailure` has reintroduced it.
 */
export async function runSyncQueue<T>(
  queue: SyncQueueName,
  work: () => Promise<T>,
  onFailure: (failure: SyncQueueFailure) => void,
  deadlineMs: number = SYNC_QUEUE_DEADLINE_MS
): Promise<T | undefined> {
  try {
    // RACED, not merely caught. The abandoned work keeps running — it holds a
    // socket this layer cannot cancel — but it no longer holds the pass, so the
    // queues after it drain, the failures are reported, and the retry timer is
    // armed. A hang costs one queue and one pass instead of the install.
    return await withDeadline(
      deadlineMs,
      () => new Error(QUEUE_TIMEOUT_MESSAGE),
      work
    );
  } catch (cause) {
    onFailure({
      queue,
      message:
        cause instanceof Error ? cause.message : 'This queue could not be read.',
    });
    return undefined;
  }
}
