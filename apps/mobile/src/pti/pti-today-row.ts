/**
 * WHAT THE TODAY CARD'S PTI ROW SAYS, and where it goes.
 *
 * THE DEFECT (real-server walk, 2026-09-09): with a signed submission still in
 * the outbox the row advertised "Pre-trip inspection · Review last report · 19
 * checks · about 2 min · Due now" — and tapping it (correctly) opened the
 * pending "Inspection logged" screen. The row was reading SERVER truth
 * (`today.preTrip.completed`, still false until the submit lands) while the
 * destination read the device. Two sources, one row, and the row was the one
 * that lied: it told a driver who had already signed and submitted that they
 * still owed an inspection.
 *
 * So the device's own pending work outranks everything else the row could say.
 * Pure and separate from the card because this decision is the whole reason the
 * row exists, and the card cannot be loaded by a renderer-less test suite.
 */

/**
 * What this phone is still holding for one inspection type.
 *
 * `null` means nothing is in flight — only then may the row talk about starting
 * an inspection at all.
 */
export type PtiPendingSubmission = 'sending' | 'not-sent' | null;

/**
 * Is there a signed submission the server has not taken yet?
 *
 * `completedAt` is the moment the driver queued the signed attestation, and
 * `retiredAt` is the moment it settled (acknowledged, or refused in a way that
 * can never be accepted). Between the two the record exists ONLY on this phone,
 * which is exactly the window the row has to be honest about.
 *
 * `blocked` is the one status the driver has to act on — it is the server's
 * refusal, not a queue — so it reads differently from an ordinary send.
 * Structural input, so this module needs no store import and stays testable.
 */
export function pendingPtiSubmission(input: {
  completedAt: string | null;
  retiredAt: string | null;
  /** The draft's `submit-inspection` command status, or null when none exists. */
  submitStatus: string | null;
}): PtiPendingSubmission {
  if (input.completedAt === null || input.retiredAt !== null) return null;
  return input.submitStatus === 'blocked' ? 'not-sent' : 'sending';
}

export interface PtiTodayRowPlan {
  detail: string | undefined;
  /** The ONE amber word this row is allowed, or null. */
  exceptionWord: string | null;
  destination: 'success' | 'gate' | 'walk';
}

/**
 * The row, decided once.
 *
 * Order is the point: pending work first, then the 396.13 gate, then the
 * ordinary start. "Due now" belongs to none of the pending states — a signed
 * inspection sitting in the outbox is not due, it is sent — and neither does
 * the gate copy, because the driver has already passed the gate for the draft
 * they are holding.
 */
export function ptiTodayRowPlan(input: {
  pendingSubmission: PtiPendingSubmission;
  reviewRequired: boolean;
  dueNow: boolean;
  /** `ptiCheckCountLabel(template)` — "19 checks · about 2 min". */
  checkLabel: string;
}): PtiTodayRowPlan {
  if (input.pendingSubmission === 'sending') {
    return { detail: 'Sending', exceptionWord: null, destination: 'success' };
  }
  if (input.pendingSubmission === 'not-sent') {
    // Amber, and it earns it: the server refused a signed DVIR and only the
    // driver can clear it.
    return {
      detail: 'Saved on this phone',
      exceptionWord: 'Not sent yet',
      destination: 'success',
    };
  }
  if (input.reviewRequired) {
    return {
      detail: `Review last report · ${input.checkLabel}`,
      exceptionWord: input.dueNow ? 'Due now' : null,
      destination: 'gate',
    };
  }
  return {
    detail: input.checkLabel,
    exceptionWord: input.dueNow ? 'Due now' : null,
    destination: 'walk',
  };
}
