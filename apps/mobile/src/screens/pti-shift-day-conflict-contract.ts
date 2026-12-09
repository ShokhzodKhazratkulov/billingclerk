/**
 * What the driver reads when an unsigned inspection they started on a previous
 * shift day still holds their work (`judgePtiDraftShiftDay` → `stale`), and
 * the two things they can do about it. Pure, so the copy is testable without
 * a renderer and the screen cannot restate it.
 *
 * The choice exists because no automatic rule may delete answers, photos or a
 * staged signature (D-2026-0910-3), and no draft may quietly file under a day
 * the driver is not inspecting on (D-2026-0910-1). "Continue" re-dates the
 * draft to today and keeps the work — the driver signs again, because the
 * attestation names the day. "Start over" deletes it, and because it is now
 * the ONE path in the app that destroys inspection evidence, it names exactly
 * what goes and asks once more before it does.
 */
export interface PtiShiftDayConflictInput {
  draftShiftDate: string;
  todayShiftDate: string;
  answers: number;
  photos: number;
  signed: boolean;
}

export interface PtiShiftDayConflictCopy {
  title: string;
  detail: string;
  continueLabel: string;
  startOverLabel: string;
  /** The confirm step behind "Start over". */
  confirmTitle: string;
  confirmDetail: string;
  confirmLabel: string;
  keepLabel: string;
  failureTitle: string;
  failureDetail: string;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** "2 answers, 3 photos and your signature" — a plain series, any subset. */
export function describePtiDraftWork(input: {
  answers: number;
  photos: number;
  signed: boolean;
}): string {
  const parts: string[] = [];
  if (input.answers > 0) parts.push(plural(input.answers, 'answer'));
  if (input.photos > 0) parts.push(plural(input.photos, 'photo'));
  if (input.signed) parts.push('your signature');
  if (parts.length === 0) return 'this inspection';
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export function ptiShiftDayConflictCopy(
  conflict: PtiShiftDayConflictInput,
  formatDay: (shiftDate: string) => string
): PtiShiftDayConflictCopy {
  const started = formatDay(conflict.draftShiftDate);
  const today = formatDay(conflict.todayShiftDate);
  return {
    title: `Started ${started}`,
    detail: `This inspection was started ${started} and never finished. Today is ${today}. Continue it as today's inspection — you will review and sign it again — or start over.`,
    continueLabel: "Continue as today's inspection",
    startOverLabel: 'Start over',
    confirmTitle: 'Start over?',
    confirmDetail: `Deletes ${describePtiDraftWork(conflict)} from ${started}. This cannot be undone.`,
    confirmLabel: 'Delete and start over',
    keepLabel: 'Keep it',
    failureTitle: 'Could not update the inspection',
    failureDetail: 'Try again. If it keeps failing, close the inspection and reopen it from Today.',
  };
}
