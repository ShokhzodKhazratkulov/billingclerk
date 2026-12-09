/**
 * When a PTI draft may be MINTED for the driver, and what to do with an
 * unsigned one whose shift day has passed — decided with no store and no
 * renderer, so every rule here is reachable from a plain `vitest run`.
 *
 * TWO DEFECTS, ONE MORNING (real-server walk, 2026-09-10; D-2026-0910-1 and
 * D-2026-0910-2 in `docs/DEFECT_LOG.md`):
 *
 * 1. THE PHANTOM DRAFT. `usePtiDraft(type, { autoStartSingle: true })` minted a
 *    new draft the instant the acknowledged one was retired — 28 to 160 ms
 *    after each of the three real acknowledgements measured on the device —
 *    because the walk screen was still mounted under review → sign → success,
 *    the retired draft had just vanished from `loadDraftByKey`, and the
 *    server's `today` answer in hand still predated the acknowledgement (its
 *    refetch landed ~1.4 s later), so `alreadyCompletedOnServer` was false. The
 *    auto-start saw "no draft, one rig, nothing on file" and did what it was
 *    told. Two gates close it: the screen has to be the one the driver is
 *    looking at, and — for a short while after an acknowledgement — the server
 *    answer has to be a LIVE one fetched after it.
 *
 * 2. THE STALE SHIFT DAY. That phantom carried `shiftDate` from the moment it
 *    was minted (2026-09-09) and nothing ever looked at it again. The next
 *    morning the Today card said "Due now" (server truth: nothing on file for
 *    the 10th), the walk resumed the phantom as-is, the attestation read
 *    "Sep 9", and the submit sent `shiftDate: 2026-09-09` — inside the server's
 *    previous-day window (`src/lib/pti-day.ts`, the 49 CFR 396.11 graveyard
 *    allowance) — so the server filed a SECOND pre-trip under the 9th with
 *    `durationSec` 41395, the 10th still had none, and the card said "Due now"
 *    again to a driver who had just inspected. `judgePtiDraftShiftDay` is the
 *    missing look.
 *
 * THE VERDICTS, and why there are four (adversarial review of the first cut,
 * D-2026-0910-3: a rule that could not tell an empty phantom from a
 * half-walked inspection would have deleted answers, photos and a staged
 * signature on a four-hour heuristic):
 *
 *  - `current`   the draft is for the server's shift day, or is signed, or
 *                there is no LIVE server answer to judge it against — nothing
 *                to do.
 *  - `recent`    a past shift day, but touched within `PTI_ABANDONED_AFTER_MS`:
 *                the walk begun at 23:50 and signed at 00:10 belongs to the
 *                shift it started in, which is exactly what the server's window
 *                exists for. Kept.
 *  - `abandoned` a past shift day, untouched for the bound, and holding NO work
 *                (no answers, photos, signature, prior review or odometer) — the
 *                phantom. Replaced silently; there is nothing to lose.
 *  - `stale`     a past shift day, untouched for the bound, and holding work.
 *                The driver's to decide: continue it as today's inspection, or
 *                start over. Never deleted behind their back.
 *
 * WHY ONLY A FRESH SERVER ANSWER MAY JUDGE. A cached `today` (`fromCache !==
 * false`) is a snapshot of some earlier moment; judging a draft against it
 * could retire work on stale information. Failing closed keeps the draft — the
 * one non-destructive choice.
 */

/** An unsigned draft from a past shift day is abandoned (or stale) after this
 *  long without a write. */
export const PTI_ABANDONED_AFTER_MS = 4 * 60 * 60 * 1000;

/**
 * How long after an acknowledgement the auto-start distrusts a server answer
 * that cannot prove it postdates the acknowledgement. `cachedApiRequest`
 * resolves with an offline snapshot on transport failure and react-query
 * stamps that with the current time, so "fetched after the acknowledgement"
 * is only meaningful for a LIVE answer; but `lastAcknowledged` never expires,
 * so an unbounded rule would hold an offline driver's next inspection hostage
 * forever. Ten minutes covers the refetch the acknowledgement triggers.
 */
export const PTI_ACKNOWLEDGEMENT_SETTLE_MS = 10 * 60 * 1000;

export interface PtiAutoStartInput {
  /** The screen that would mint the draft is the one on top — not a walk
   *  screen sitting under review/sign/success in the stack. */
  focused: boolean;
  /** The LOCAL draft query has answered. */
  hydrated: boolean;
  hasDraft: boolean;
  alreadyCompletedOnServer: boolean;
  equipmentOptionCount: number;
  /**
   * When the `today` answer in hand was fetched (react-query `dataUpdatedAt`,
   * epoch ms; 0 when there is none).
   */
  todayFetchedAt: number;
  /** `cachedApiRequest`'s offline-snapshot flag; only `false` is a live answer. */
  todayFromCache: boolean | null;
  /** `PtiStore.lastAcknowledged[type].acknowledgedAt`, or null if never. */
  lastAcknowledgedAt: string | null;
  /** Epoch ms. */
  now: number;
}

export function shouldAutoStartPtiDraft(input: PtiAutoStartInput): boolean {
  if (!input.focused || !input.hydrated || input.hasDraft) return false;
  if (input.alreadyCompletedOnServer || input.equipmentOptionCount !== 1) return false;
  if (input.lastAcknowledgedAt !== null) {
    const acknowledgedAt = Date.parse(input.lastAcknowledgedAt);
    if (
      !Number.isNaN(acknowledgedAt) &&
      input.now - acknowledgedAt < PTI_ACKNOWLEDGEMENT_SETTLE_MS
    ) {
      if (input.todayFromCache !== false) return false;
      if (input.todayFetchedAt <= acknowledgedAt) return false;
    }
  }
  return true;
}

/** The slice of `GET /pti/today` the shift-day rule needs. */
export interface PtiShiftTruth {
  /** The driver-local shift day the server is currently accepting, YYYY-MM-DD. */
  shiftDate: string;
  /** `cachedApiRequest`'s offline-snapshot flag; only `false` is a live answer. */
  fromCache: boolean | null;
}

/** The fields of a `PtiDraft` the rules read — structural, so a test needs no
 *  whole draft and the store needs no import. */
export interface PtiDraftLifetimeSlice {
  completedAt: string | null;
  retiredAt: string | null;
  shiftDate: string | null;
  startedAt: string;
  updatedAt: string;
  answers: Readonly<Record<string, unknown>>;
  photos: readonly unknown[];
  signatureUri: string | null;
  priorReview: unknown;
  odometer: number | null;
}

export type PtiDraftWorkSlice = Pick<
  PtiDraftLifetimeSlice,
  'answers' | 'photos' | 'signatureUri' | 'priorReview' | 'odometer'
>;

/**
 * Whether a driver has put anything into this draft. Zone timings are NOT
 * work: they are telemetry, and a blurred walk screen on an older build wrote
 * them into the phantom itself.
 */
export function ptiDraftHoldsWork(draft: PtiDraftWorkSlice): boolean {
  return (
    Object.keys(draft.answers).length > 0 ||
    draft.photos.length > 0 ||
    draft.signatureUri !== null ||
    draft.priorReview !== null ||
    draft.odometer !== null
  );
}

export type PtiShiftDayVerdict = 'current' | 'recent' | 'abandoned' | 'stale';

export function judgePtiDraftShiftDay(input: {
  draft: PtiDraftLifetimeSlice;
  today: PtiShiftTruth | null;
  now: Date;
}): PtiShiftDayVerdict {
  const { draft, today } = input;
  if (today === null || today.fromCache !== false) return 'current';
  if (draft.completedAt !== null || draft.retiredAt !== null) return 'current';
  if (draft.shiftDate === null || draft.shiftDate === today.shiftDate) return 'current';
  const touchedAt = Date.parse(draft.updatedAt || draft.startedAt);
  if (Number.isNaN(touchedAt)) return 'current';
  if (input.now.getTime() - touchedAt < PTI_ABANDONED_AFTER_MS) return 'recent';
  return ptiDraftHoldsWork(draft) ? 'stale' : 'abandoned';
}

/** The one verdict that may delete without asking: no work, no future. */
export function isAbandonedPtiDraft(input: {
  draft: PtiDraftLifetimeSlice;
  today: PtiShiftTruth | null;
  now: Date;
}): boolean {
  return judgePtiDraftShiftDay(input) === 'abandoned';
}
