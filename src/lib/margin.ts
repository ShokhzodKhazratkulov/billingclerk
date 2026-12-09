/**
 * Driver margin-percent parsing at the client trust boundary.
 *
 * `marginPercent` is the company's cut (0–100), NOT money — a wrong value
 * silently changes real settlement math. This parser is deliberately strict:
 *  - Number(), NOT parseFloat: parseFloat("1o") salvages 1 from a typo, while
 *    Number("1o") is NaN. The strictness is the fix — a typo must not persist.
 *  - Reject (→ null) out-of-range instead of clamping: a silent clamp is the
 *    same class of surprise as the old silent zero, and it mirrors the server
 *    zod (driverCreateSchema.marginPercent .min(0).max(100), validation.ts),
 *    which rejects rather than clamps.
 * "" (or whitespace) → null means "unset", never a fabricated 0.
 */
export function parseMarginPercent(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return null;
  if (n < 0 || n > 100) return null;
  return n;
}

/**
 * UI-edge conversion between the two equivalent framings of the SAME 0–100
 * split, per the owner's driver-pay-first UI decision:
 *  - STORAGE (`Driver.marginPercent`, the API payload field, and every
 *    settlement consumer — `settle()` in money.ts): the COMPANY's cut.
 *  - UI (every margin input label + the driver-facing "Keeps N%" chip): the
 *    DRIVER's pay share, because that's the number drivers and dispatchers
 *    think in.
 *
 * Both directions are literally the same `100 − x` reflection — company cut
 * and driver pay always sum to 100 — so one helper would do, but two named
 * functions keep call sites self-documenting about which edge they're at.
 * Rounding to 2 decimals kills float noise (e.g. 100 - 87.9 =
 * 12.099999999999994) without losing any precision a human would ever type
 * into these percent inputs.
 */
export function companyCutToDriverPay(cut: number): number {
  return Math.round((100 - cut) * 100) / 100;
}

/** Inverse of {@link companyCutToDriverPay} — same `100 − x` reflection. */
export function driverPayToCompanyCut(pay: number): number {
  return Math.round((100 - pay) * 100) / 100;
}

/**
 * Convert the legacy stored company-cut percentage to the driver's share in
 * integer basis points for a Trip compensation policy.
 *
 * This is deliberately a named boundary conversion: `Driver.marginPercent`
 * and `DriverCompensationPolicy.percentBps` have opposite polarity. Keeping
 * the conversion here prevents settlement callers from sprinkling ambiguous
 * `100 - value` arithmetic through money paths.
 */
export function companyCutPercentToDriverShareBps(cut: number): number {
  if (!Number.isFinite(cut) || cut < 0 || cut > 100) {
    throw new RangeError(`Company cut must be a finite percentage from 0 to 100, got ${cut}`);
  }
  const bps = Math.round(companyCutToDriverPay(cut) * 100);
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) {
    throw new RangeError(`Driver share basis points are outside 0 to 10000, got ${bps}`);
  }
  return bps;
}
