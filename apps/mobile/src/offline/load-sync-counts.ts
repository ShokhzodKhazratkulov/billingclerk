/**
 * THE PER-LOAD COUNTERS BOTH QUEUES REPORT, and how the two are folded into one.
 *
 * Split out of `driver-outbox-contract.ts` at the 600-line ceiling. The seam is
 * a real one: everything left in that module is about the ORDER and
 * ELIGIBILITY of commands, and this is about what the surfaces are told once
 * they have settled. Structural on purpose, so neither this module nor its
 * callers gain a path into a durable store.
 */

/** The per-load counters the driver's banner reads. Structural, so this module
 *  keeps no path into either store. */
export interface LoadSyncCounts {
  pending: number;
  blocked: number;
  syncing: number;
  needsAttention: number;
  awaitingCloseout: number;
  reason: string | null;
  reasonDetail: unknown;
  reasonError: string | null;
  /**
   * WHICH ROW the reason above came from, so a consumer can tell whether it
   * belongs to the branch it is about to take.
   *
   * Every surface that renders these counters branches on `blocked` before
   * `needsAttention`, because a blocked row is the more severe fact. The reason
   * used to be first-refusal-wins across BOTH statuses, so a load holding a
   * blocked `assignment_changed` beside a needs-attention `cod_unresolved`
   * printed the blocked branch's words over the COD headline: a sentence
   * describing a refusal other than the one being reported
   * (D-2026-0909-8). Null when no refused row named a reason at all.
   */
  reasonStatus: RefusalReasonStatus;
}

/** The status of the row a summary's refusal fields were taken from. */
export type RefusalReasonStatus = 'blocked' | 'needs_attention' | null;

/**
 * Fold this outbox's counters into the inspection outbox's, per load.
 *
 * ONE banner, two queues. Reporting them separately would let a load show
 * "everything synced" from one store while the other holds an unsent arrival,
 * and the driver has no way to know there are two.
 *
 * The refusal fields move TOGETHER and the incumbent wins: a detail from one
 * queue printed beside a reason from the other would describe a refusal neither
 * server ever sent.
 *
 * The one exception is SEVERITY, and it is the same rule the consumers branch
 * on. The inspection queue only ever records a needs-attention reason, so
 * without this a blocked refusal from the driver queue merged into an
 * inspection summary would be reported under the blocked branch with the
 * attention row's words. A blocked reason therefore outranks an attention one
 * from either side, and all four fields travel together whichever way it goes.
 */
export function mergeLoadSyncCounts(
  base: LoadSyncCounts | undefined,
  addition: LoadSyncCounts
): LoadSyncCounts {
  if (!base) return addition;
  const winner =
    base.reason === null ||
    (base.reasonStatus !== 'blocked' && addition.reasonStatus === 'blocked')
      ? addition
      : base;
  return {
    pending: base.pending + addition.pending,
    blocked: base.blocked + addition.blocked,
    syncing: base.syncing + addition.syncing,
    needsAttention: base.needsAttention + addition.needsAttention,
    awaitingCloseout: base.awaitingCloseout + addition.awaitingCloseout,
    reason: winner.reason,
    reasonDetail: winner.reasonDetail,
    reasonError: winner.reasonError,
    reasonStatus: winner.reasonStatus,
  };
}
