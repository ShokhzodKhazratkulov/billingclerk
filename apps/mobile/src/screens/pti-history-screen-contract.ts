/**
 * The PTI history row's duration flag, worded for the driver reading it.
 *
 * `flaggedQuick` (`pti-schemas.ts`) is telemetry: the office's own signal for
 * an inspection completed fast enough to warrant a second look. "Flagged
 * quick" said that TO the driver, on their own history row, in the office's
 * own vocabulary — a 53-second post-trip read back as an accusation with no
 * context. The flag is not removed (dispatch surfaces still need it, and
 * still get the raw boolean); this only supplies the sentence a driver reads.
 *
 * NO NUMBER. The flag's only producer, `isPtiFlaggedQuick` (`src/lib/pti-day.ts`),
 * fires under `PTI_QUICK_THRESHOLD_SEC` — 60 seconds — but the label this
 * replaces said "Under 2 min", a number twice the real threshold and wrong the
 * moment either value drifts. This label states no number at all, so nothing
 * here can disagree with the constant; the contract test reads
 * `PTI_QUICK_THRESHOLD_SEC` directly out of `pti-day.ts` so a number put back
 * here has to match it.
 */
export function ptiDurationFlagLabel(flaggedQuick: boolean): string | null {
  return flaggedQuick ? 'Quick inspection' : null;
}
